"""FastAPI + APScheduler в одном процессе."""
from __future__ import annotations

import asyncio
import logging
import re
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse

from app import alerts, reporter, rnp
from app.config import FEATURE_NAMES, Settings, load_projects, load_settings, select_projects
from app.storage import Storage
from app.webhooks import router as webhooks_router

log = logging.getLogger("cool_traffic")

STATIC_DIR = Path(__file__).parent / "static"


def last_fire_time(trigger: CronTrigger, now: datetime, lookback_days: int = 8) -> datetime | None:
    """Последний момент <= now, когда cron должен был сработать (APScheduler 3 не умеет это сам)."""
    t = trigger.get_next_fire_time(None, now - timedelta(days=lookback_days))
    last = None
    while t and t <= now:
        last = t
        t = trigger.get_next_fire_time(t, t + timedelta(seconds=1))
    return last


class RedactSecretsFilter(logging.Filter):
    """Убирает ?secret=… и hub.verify_token=… из access-лога uvicorn (вебхуки сайтов передают секрет в URL)."""

    _pattern = re.compile(r"((?:secret|hub\.verify_token|access_token)=)[^&\s]+", re.IGNORECASE)

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(self._pattern.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args)
        return True


class JobBusy(Exception):
    pass


class Runtime:
    """Общее состояние процесса: настройки, SQLite, HTTP-клиент, блокировки задач."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.storage = Storage(settings.state_db_path)
        self.http = httpx.AsyncClient(timeout=60)
        self.locks = {name: asyncio.Lock() for name in ("rnp", "alerts", "report")}
        self.scheduler: AsyncIOScheduler | None = None

    def job_fn(self, name: str) -> Callable[..., Awaitable[dict]]:
        return {"rnp": rnp.sync_rnp, "alerts": alerts.check_alerts, "report": reporter.weekly_report}[name]

    async def run_job(self, name: str, trigger: str, **kwargs: Any) -> dict:
        lock = self.locks[name]
        if lock.locked():
            raise JobBusy(name)
        async with lock:
            run_id = self.storage.start_run(name, trigger)
            log.info("▶ %s (%s) run_id=%s", name, trigger, run_id)
            try:
                result = await self.job_fn(name)(self.settings, self.storage, self.http, **kwargs)
                n_ok, n_err = len(result.get("projects", {})), len(result.get("errors", {}))
                status = "ok" if not n_err else ("partial" if n_ok else "error")
            except Exception as e:
                log.exception("Задача %s упала", name)
                result, status = {"error": f"{type(e).__name__}: {e}"}, "error"
            self.storage.finish_run(run_id, status, _summary(result))
            log.info("■ %s завершена: %s", name, status)
            return {"job": name, "run_id": run_id, "status": status, "mock_mode": self.settings.mock_mode,
                    "dry_run": self.settings.dry_run, "result": result}

    async def scheduled(self, name: str) -> None:
        try:
            await self.run_job(name, "schedule")
        except JobBusy:
            log.warning("Пропуск планового запуска %s: задача уже выполняется", name)

    def start_scheduler(self) -> None:
        s = self.settings
        sched = AsyncIOScheduler(timezone=s.tz)
        common = {"max_instances": 1, "coalesce": True, "misfire_grace_time": 3600}
        # ВНИМАНИЕ: в cron дни недели указывайте именами (mon, tue…) — в APScheduler 0 = понедельник
        rnp_trigger = CronTrigger.from_crontab(s.rnp_cron, timezone=s.tz)
        report_trigger = CronTrigger.from_crontab(s.report_cron, timezone=s.tz)
        now = datetime.now(s.tz)
        sched.add_job(self.scheduled, rnp_trigger, args=["rnp"], id="rnp", **common)
        # первая проверка алертов — через минуту после старта, дальше по интервалу
        sched.add_job(self.scheduled, IntervalTrigger(minutes=s.alerts_interval_minutes, timezone=s.tz),
                      args=["alerts"], id="alerts", next_run_time=now + timedelta(minutes=1), **common)
        sched.add_job(self.scheduled, report_trigger, args=["report"], id="report", **common)

        # Планировщик хранит задачи в памяти: если контейнер лежал в момент запуска — догоняем.
        for name, trigger, window in (("rnp", rnp_trigger, timedelta(days=7)),
                                      ("report", report_trigger, timedelta(hours=24))):
            if name == "report" and not self.storage.has_runs("report"):
                continue  # первый деплой не должен сразу слать клиентам «пропущенный» отчёт
            last = last_fire_time(trigger, now)
            done = self.storage.last_success_at(name)
            if last and now - last <= window and (done is None or datetime.fromisoformat(done) < last):
                log.warning("Пропущен плановый запуск %s (%s) — догоняю через 30 секунд", name, last)
                sched.add_job(self.scheduled, "date", run_date=now + timedelta(seconds=30), args=[name],
                              id=f"{name}_catchup", **common)
        sched.start()
        self.scheduler = sched

    async def close(self) -> None:
        if self.scheduler:
            self.scheduler.shutdown(wait=False)
        await self.http.aclose()


def _summary(result: dict) -> dict:
    """Краткая сводка для лога в SQLite (без тяжёлых полей вроде текстов отчётов)."""
    out: dict[str, Any] = {k: v for k, v in result.items() if k not in ("projects",)}
    projects = {}
    for pid, r in (result.get("projects") or {}).items():
        slim = {k: v for k, v in r.items() if k not in ("text", "facts", "data")}
        if "rows" in slim:  # rnp: без полных данных строк
            slim["rows"] = [{k: v for k, v in row.items() if k != "data"} for row in slim["rows"]]
        projects[pid] = slim
    out["projects"] = projects
    return out


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = load_settings()
    logging.basicConfig(level=settings.log_level.upper(), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # httpx логирует URL с access_token
    logging.getLogger("apscheduler").setLevel(logging.WARNING)
    logging.getLogger("uvicorn.access").addFilter(RedactSecretsFilter())

    projects = load_projects(settings)  # валидация конфига на старте: падаем сразу, а не в 8 утра
    if not settings.mock_mode:
        if not settings.api_token:
            log.warning("API_TOKEN не задан: /run/*, /runs, /projects и /outbox (там телефоны лидов) открыты "
                        "без ключа. Не выставляйте порт сервиса в интернет без API_TOKEN.")
        if not settings.meta_app_secret and any(p.features.leads_webhook for p in projects):
            log.warning("META_APP_SECRET не задан: подпись вебхуков Meta (X-Hub-Signature-256) не проверяется.")
    runtime = Runtime(settings)
    runtime.storage.mark_stale_runs()
    if settings.scheduler_enabled:
        runtime.start_scheduler()
    log.info("Cool Traffic MVP запущен: MOCK_MODE=%s DRY_RUN=%s TZ=%s", settings.mock_mode, settings.dry_run,
             settings.timezone)
    app.state.runtime = runtime
    try:
        yield
    finally:
        await runtime.close()


app = FastAPI(title="Cool Traffic MVP — РНП + Алерты + Автоотчёты + Лиды", version="0.2.0", lifespan=lifespan)
# Вебхуки лидов не требуют X-API-Key (их вызывают сайты и Meta): защита — webhook_secret / подпись Meta
app.include_router(webhooks_router)


def get_runtime() -> Runtime:
    return app.state.runtime


def require_token(x_api_key: str | None = Header(default=None), rt: Runtime = Depends(get_runtime)) -> None:
    if rt.settings.api_token and x_api_key != rt.settings.api_token:
        raise HTTPException(status_code=401, detail="Неверный или отсутствующий X-API-Key")


async def _run(rt: Runtime, name: str, **kwargs: Any) -> JSONResponse:
    if kwargs.get("project_id"):
        try:
            select_projects(rt.settings, kwargs["project_id"])
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    try:
        payload = await rt.run_job(name, "manual", **kwargs)
    except JobBusy:
        raise HTTPException(status_code=409, detail=f"Задача {name} уже выполняется")
    code = 500 if payload["status"] == "error" else 200
    return JSONResponse(payload, status_code=code)


def _projects_summary(rt: Runtime, detailed: bool) -> dict:
    """Сводка по активным проектам и их модулям — без секретов, токенов и ID таблиц."""
    try:
        projects = load_projects(rt.settings)
    except Exception as e:  # битый projects.yaml не должен ронять liveness-проверку
        return {"error": f"{type(e).__name__}: {e}"}
    summary: dict[str, Any] = {
        "active": len(projects),
        "enabled_by_feature": {f: sum(getattr(p.features, f) for p in projects) for f in FEATURE_NAMES},
    }
    if detailed:
        summary["projects"] = [
            {"project_id": p.project_id, "name": p.name, "features": p.features.model_dump()} for p in projects
        ]
    return summary


@app.get("/health")
async def health(rt: Runtime = Depends(get_runtime), x_api_key: str | None = Header(default=None)) -> dict:
    next_runs = {}
    if rt.scheduler:
        for job in rt.scheduler.get_jobs():
            next_runs[job.id] = job.next_run_time.isoformat() if job.next_run_time else None
    last_runs = rt.storage.last_runs()
    failing = sorted(job for job, r in last_runs.items() if r["status"] in ("error", "partial"))
    return {
        # HTTP всегда 200 (это liveness для Docker); проблемы прогонов — в status/failing_jobs
        "status": "degraded" if failing else "ok",
        "failing_jobs": failing,
        "mock_mode": rt.settings.mock_mode,
        "dry_run": rt.settings.dry_run,
        "timezone": rt.settings.timezone,
        "scheduler": {"enabled": rt.scheduler is not None, "next_runs": next_runs},
        "last_runs": last_runs,
        # список проектов — только если API_TOKEN не задан или передан верный X-API-Key;
        # без ключа (например, Docker healthcheck) — только количества
        "projects": _projects_summary(rt, not rt.settings.api_token or x_api_key == rt.settings.api_token),
    }


@app.post("/run/rnp", dependencies=[Depends(require_token)])
async def run_rnp(
    rt: Runtime = Depends(get_runtime),
    date_: date | None = Query(default=None, alias="date", description="Дата YYYY-MM-DD (по умолчанию вчера)"),
    project_id: str | None = None,
):
    return await _run(rt, "rnp", target_date=date_, project_id=project_id)


@app.post("/run/alerts", dependencies=[Depends(require_token)])
async def run_alerts(rt: Runtime = Depends(get_runtime), project_id: str | None = None):
    return await _run(rt, "alerts", project_id=project_id)


@app.post("/run/report", dependencies=[Depends(require_token)])
async def run_report(
    rt: Runtime = Depends(get_runtime),
    end_date: date | None = Query(default=None, description="Последний день недели (по умолчанию вчера)"),
    project_id: str | None = None,
):
    return await _run(rt, "report", end_date=end_date, project_id=project_id)


@app.get("/outbox", dependencies=[Depends(require_token)])
async def outbox(rt: Runtime = Depends(get_runtime), limit: int = Query(default=20, le=200)):
    """Последние исходящие сообщения (в MOCK_MODE — то, что ушло бы в Telegram)."""
    return rt.storage.recent_outbox(limit)


@app.get("/runs", dependencies=[Depends(require_token)])
async def runs(rt: Runtime = Depends(get_runtime), limit: int = Query(default=30, le=200)):
    """История запусков из state.db (со сводкой результата)."""
    return rt.storage.recent_runs(limit)


@app.get("/projects", dependencies=[Depends(require_token)])
async def projects(rt: Runtime = Depends(get_runtime)):
    """Проекты из projects.yaml БЕЗ секретов — только что настроено и какие пороги."""
    out = []
    for p in load_projects(rt.settings, only_enabled=False):
        out.append({
            "project_id": p.project_id,
            "name": p.name,
            "enabled": p.enabled,
            "currency": p.currency,
            "meta_ad_account_id": p.meta_ad_account_id,
            "meta_token_set": bool(p.meta_token(rt.settings)),
            "crm_type": p.crm_type,
            "google_sheet_id": p.google_sheet_id,
            "sheet_tab_name": p.sheet_tab_name,
            "telegram_chat_set": bool(p.chat_id(rt.settings)),
            "alert_rules": p.alert_rules.model_dump(),
            "features": p.features.model_dump(),
            "mock_profile": p.mock_profile if rt.settings.mock_mode else None,
        })
    return out


@app.get("/", include_in_schema=False)
async def index():
    """Веб-панель. Сама страница данных не содержит — всё грузится через API (с X-API-Key, если задан)."""
    return FileResponse(STATIC_DIR / "index.html")
