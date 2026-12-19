"""FastAPI + APScheduler в одном процессе."""
from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import date
from typing import Any, Awaitable, Callable

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.responses import JSONResponse

from app import alerts, reporter, rnp
from app.config import Settings, load_projects, load_settings
from app.storage import Storage

log = logging.getLogger("cool_traffic")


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
        sched.add_job(self.scheduled, CronTrigger.from_crontab(s.rnp_cron, timezone=s.tz), args=["rnp"], id="rnp", **common)
        sched.add_job(self.scheduled, IntervalTrigger(minutes=s.alerts_interval_minutes, timezone=s.tz),
                      args=["alerts"], id="alerts", **common)
        sched.add_job(self.scheduled, CronTrigger.from_crontab(s.report_cron, timezone=s.tz), args=["report"],
                      id="report", **common)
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
        projects[pid] = {k: v for k, v in r.items() if k not in ("text", "facts", "data")}
    out["projects"] = projects
    return out


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = load_settings()
    logging.basicConfig(level=settings.log_level.upper(), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # httpx логирует URL с access_token
    logging.getLogger("apscheduler").setLevel(logging.WARNING)

    load_projects(settings)  # валидация конфига на старте: падаем сразу, а не в 8 утра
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


app = FastAPI(title="Cool Traffic MVP — РНП + Алерты + Автоотчёты", version="0.1.0", lifespan=lifespan)


def get_runtime() -> Runtime:
    return app.state.runtime


def require_token(x_api_key: str | None = Header(default=None), rt: Runtime = Depends(get_runtime)) -> None:
    if rt.settings.api_token and x_api_key != rt.settings.api_token:
        raise HTTPException(status_code=401, detail="Неверный или отсутствующий X-API-Key")


async def _run(rt: Runtime, name: str, **kwargs: Any) -> JSONResponse:
    try:
        payload = await rt.run_job(name, "manual", **kwargs)
    except JobBusy:
        raise HTTPException(status_code=409, detail=f"Задача {name} уже выполняется")
    code = 500 if payload["status"] == "error" else 200
    return JSONResponse(payload, status_code=code)


@app.get("/health")
async def health(rt: Runtime = Depends(get_runtime)) -> dict:
    next_runs = {}
    if rt.scheduler:
        for job in rt.scheduler.get_jobs():
            next_runs[job.id] = job.next_run_time.isoformat() if job.next_run_time else None
    return {
        "status": "ok",
        "mock_mode": rt.settings.mock_mode,
        "dry_run": rt.settings.dry_run,
        "timezone": rt.settings.timezone,
        "scheduler": {"enabled": rt.scheduler is not None, "next_runs": next_runs},
        "last_runs": rt.storage.last_runs(),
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
