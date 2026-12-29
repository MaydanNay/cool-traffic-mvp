"""FastAPI + APScheduler в одном процессе."""
from __future__ import annotations

import asyncio
import logging
import re
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal
from zoneinfo import ZoneInfo

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field

from app import ads_report, alerts, attribution, capi, capi_dashboard, onboarding, playbooks, reporter, rnp
from app.attribution import hash_phone
from app.config import FEATURE_NAMES, Settings, load_projects, load_settings, select_projects, select_projects_for_workspace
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
        self.locks = {name: asyncio.Lock() for name in ("rnp", "alerts", "report", "capi_sync", "playbooks")}
        self.scheduler: AsyncIOScheduler | None = None

    def job_fn(self, name: str) -> Callable[..., Awaitable[dict]]:
        return {
            "rnp": rnp.sync_rnp,
            "alerts": alerts.check_alerts,
            "report": reporter.weekly_report,
            "capi_sync": capi.sync_capi,
            "playbooks": playbooks.sync_playbooks,
        }[name]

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
        playbooks_trigger = CronTrigger.from_crontab(s.playbooks_cron, timezone=s.tz)
        now = datetime.now(s.tz)
        sched.add_job(self.scheduled, rnp_trigger, args=["rnp"], id="rnp", **common)
        # первая проверка алертов — через минуту после старта, дальше по интервалу
        sched.add_job(self.scheduled, IntervalTrigger(minutes=s.alerts_interval_minutes, timezone=s.tz),
                      args=["alerts"], id="alerts", next_run_time=now + timedelta(minutes=1), **common)
        sched.add_job(self.scheduled, report_trigger, args=["report"], id="report", **common)
        sched.add_job(self.scheduled, playbooks_trigger, args=["playbooks"], id="playbooks", **common)
        sched.add_job(self.scheduled, IntervalTrigger(minutes=5, timezone=s.tz),
                      args=["capi_sync"], id="capi_sync", next_run_time=now + timedelta(minutes=2), **common)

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
    saved = runtime.storage.get_ui_settings()
    if saved:
        allowed = ("timezone", "rnp_cron", "alerts_interval_minutes", "report_cron", "telegram_default_chat_id")
        updates = {k: v for k, v in saved.items() if k in allowed}
        if updates:
            runtime.settings = runtime.settings.model_copy(update=updates)
    runtime.storage.mark_stale_runs()
    if runtime.settings.scheduler_enabled:
        runtime.start_scheduler()
    log.info("Cool Traffic MVP запущен: MOCK_MODE=%s DRY_RUN=%s TZ=%s", runtime.settings.mock_mode,
             runtime.settings.dry_run, runtime.settings.timezone)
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


def require_onboarding_auth(
    x_api_key: str | None = Header(default=None),
    x_onboarding_secret: str | None = Header(default=None),
    secret: str | None = Query(default=None),
    rt: Runtime = Depends(get_runtime),
) -> None:
    """Авторизация для POST /onboarding/brief: X-API-Key или ONBOARDING_WEBHOOK_SECRET."""
    api_tok = rt.settings.api_token
    ob_sec = rt.settings.onboarding_webhook_secret
    if not api_tok and not ob_sec:
        return
    if api_tok and x_api_key == api_tok:
        return
    if ob_sec and (x_onboarding_secret == ob_sec or secret == ob_sec):
        return
    raise HTTPException(status_code=401, detail="Неверный или отсутствующий ключ авторизации")


async def _run(rt: Runtime, name: str, **kwargs: Any) -> JSONResponse:
    if kwargs.get("project_id"):
        try:
            if kwargs.get("workspace_id") is not None:
                select_projects_for_workspace(rt.settings, kwargs["project_id"], kwargs["workspace_id"])
            else:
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


@app.post("/run/capi-sync", dependencies=[Depends(require_token)])
async def run_capi_sync(
    rt: Runtime = Depends(get_runtime),
    project_id: str | None = None,
    workspace_id: str | None = None,
):
    """Ручной прогон матчинга и отправки событий атрибуции в Meta CAPI (с изоляцией по workspace_id)."""
    if project_id:
        try:
            select_projects_for_workspace(rt.settings, project_id, workspace_id)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    return await _run(rt, "capi_sync", project_id=project_id, workspace_id=workspace_id)


@app.post("/run/playbooks", dependencies=[Depends(require_token)])
async def run_playbooks(
    rt: Runtime = Depends(get_runtime),
    end_date: date | None = Query(default=None, description="Последний день недели (по умолчанию вчера)"),
    project_id: str | None = None,
    top_n: int | None = Query(default=None, ge=1, le=100),
    sync_notion: bool = Query(default=False, description="Синхронизировать топ-связки в Notion"),
):
    """Еженедельная выгрузка топ-объявлений и креативов из Meta Ads."""
    return await _run(rt, "playbooks", end_date=end_date, project_id=project_id, top_n=top_n, sync_notion=sync_notion)


@app.get("/playbooks", dependencies=[Depends(require_token)])
async def list_playbooks(
    rt: Runtime = Depends(get_runtime),
    project_id: str | None = None,
    workspace_id: str | None = None,
    niche: str | None = None,
    period_from: str | None = None,
    period_to: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
) -> dict:
    """Список сохранённых связок и креативов с изоляцией по project_id / workspace_id."""
    if project_id:
        try:
            select_projects(rt.settings, project_id)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    items = rt.storage.list_creative_playbooks(
        project_id=project_id,
        workspace_id=workspace_id,
        niche=niche,
        period_from=period_from,
        period_to=period_to,
        limit=limit,
    )
    return {"count": len(items), "items": items}


@app.get("/playbooks/export", dependencies=[Depends(require_token)])
async def export_playbooks(
    rt: Runtime = Depends(get_runtime),
    format: Literal["json", "csv"] = Query(default="json"),
    project_id: str | None = None,
    workspace_id: str | None = None,
    niche: str | None = None,
    period_from: str | None = None,
    period_to: str | None = None,
    limit: int = Query(default=200, ge=1, le=500),
):
    """Экспорт базы связок и креативов (JSON или CSV) для Mimora Research."""
    if project_id:
        try:
            select_projects(rt.settings, project_id)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    items = rt.storage.list_creative_playbooks(
        project_id=project_id,
        workspace_id=workspace_id,
        niche=niche,
        period_from=period_from,
        period_to=period_to,
        limit=limit,
    )
    if format == "csv":
        csv_body = playbooks.export_playbooks_csv(items)
        return Response(
            content=csv_body,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="creative_playbooks.csv"'},
        )
    return {"count": len(items), "items": items}


@app.get("/attribution/summary", dependencies=[Depends(require_token)])
async def attribution_summary(rt: Runtime = Depends(get_runtime), project_id: str | None = None) -> dict:
    """Сводка сквозной аналитики и ROMI по источникам, кампаниям и объявлениям."""
    if project_id:
        try:
            select_projects(rt.settings, project_id)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    return attribution.build_attribution_summary(rt.storage, project_id)


# ------------------------------------------------------------------ Сквозная аналитика и Meta CAPI (4-й продукт)

class CapiLeadCreateIn(BaseModel):
    project_id: str
    name: str | None = None
    phone: str | None = None
    source: Literal["whatsapp", "instagram", "web", "meta_leadgen", "crm"] = "whatsapp"
    region: str | None = None
    ad_id: str | None = None
    ad_name: str | None = None
    campaign_id: str | None = None
    ctwa_clid: str | None = None
    stage: Literal["new", "in_progress", "qualified", "won", "lost"] = "new"
    value: float = 0.0
    currency: str = "KZT"


class CapiLeadPatchIn(BaseModel):
    stage: Literal["new", "in_progress", "qualified", "won", "lost"]
    value: float | None = None
    currency: str | None = None


@app.get("/analytics/dashboard", dependencies=[Depends(require_token)])
async def analytics_dashboard(
    rt: Runtime = Depends(get_runtime),
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
) -> dict:
    """Раздел 3.1 ТЗ: общая статистика в тенге, 4 этапа воронки, регионы и кабинеты."""
    if project_id:
        try:
            select_projects_for_workspace(rt.settings, project_id, workspace_id)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    return await capi_dashboard.build_dashboard_overview(
        rt.settings, rt.storage, rt.http,
        project_id=project_id, workspace_id=workspace_id, date_from=date_from, date_to=date_to,
    )


@app.get("/analytics/ads", dependencies=[Depends(require_token)])
async def analytics_ads(
    rt: Runtime = Depends(get_runtime),
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    refresh: bool = False,
) -> dict:
    """Экран «Реклама»: итоги, кампании, группы и объявления с продажами, всё в тенге."""
    try:
        return await ads_report.build_ads_report(
            rt.settings, rt.storage, rt.http,
            project_id=project_id, workspace_id=workspace_id,
            date_from=date_from, date_to=date_to, refresh=refresh,
        )
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e.args[0]))


@app.get("/analytics/creatives", dependencies=[Depends(require_token)])
async def analytics_creatives(
    rt: Runtime = Depends(get_runtime),
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
) -> dict:
    """Раздел 3.2 ТЗ: ROI-аналитика по креативам, воронка на объявление, превью и график."""
    if project_id:
        try:
            select_projects_for_workspace(rt.settings, project_id, workspace_id)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    return await capi_dashboard.build_creatives_analytics(
        rt.settings, rt.storage, rt.http,
        project_id=project_id, workspace_id=workspace_id, date_from=date_from, date_to=date_to,
    )


@app.get("/analytics/leads", dependencies=[Depends(require_token)])
async def analytics_leads(
    rt: Runtime = Depends(get_runtime),
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    stage: str | None = None,
    capi_status: str | None = None,
    q: str | None = None,
    limit: int = Query(default=200, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict:
    """Раздел 3.3 ТЗ: единая база заявок (для проектов с CRM и без CRM) с пагинацией."""
    if project_id:
        try:
            select_projects_for_workspace(rt.settings, project_id, workspace_id)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    return capi_dashboard.list_analytics_leads(
        rt.settings, rt.storage,
        project_id=project_id, workspace_id=workspace_id, date_from=date_from, date_to=date_to,
        stage=stage, capi_status=capi_status, q=q, limit=limit, offset=offset,
    )


@app.post("/analytics/leads", dependencies=[Depends(require_token)])
async def analytics_lead_create(
    payload: CapiLeadCreateIn,
    workspace_id: str | None = None,
    rt: Runtime = Depends(get_runtime),
) -> dict:
    """Ручное создание заявки в единой базе (для проектов без CRM)."""
    try:
        project = select_projects_for_workspace(rt.settings, payload.project_id, workspace_id)[0]
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e.args[0]))
    ext_id = f"manual:{payload.project_id}:{int(datetime.now().timestamp() * 1000)}"
    lead = rt.storage.upsert_capi_lead(
        project_id=project.project_id,
        external_id=ext_id,
        source=payload.source,
        crm_mode="manual",
        lead_name=payload.name,
        phone=payload.phone,
        phone_hash=hash_phone(payload.phone) if payload.phone else None,
        region=payload.region,
        ad_id=payload.ad_id,
        ad_name=payload.ad_name,
        campaign_id=payload.campaign_id,
        ctwa_clid=payload.ctwa_clid,
        stage=payload.stage,
        value=float(payload.value or 0.0),
        currency=(payload.currency or "KZT").upper(),
    )
    capi_result = None
    if payload.stage in ("qualified", "won"):
        capi_result = await capi_dashboard.dispatch_lead_capi_conversion(
            rt.settings, rt.storage, rt.http, project, lead, payload.stage
        )
        lead = rt.storage.get_capi_lead(lead["id"]) or lead
    return {"ok": True, "lead": lead, "capi": capi_result}


@app.patch("/analytics/leads/{lead_id}", dependencies=[Depends(require_token)])
async def analytics_lead_patch(
    lead_id: int,
    payload: CapiLeadPatchIn,
    workspace_id: str | None = None,
    rt: Runtime = Depends(get_runtime),
) -> dict:
    """Ручная смена этапа заявки (проекты без CRM) с автоматической отправкой в Meta CAPI."""
    lead = rt.storage.get_capi_lead(lead_id)
    if not lead:
        raise HTTPException(status_code=404, detail="Заявка не найдена")
    try:
        project = select_projects_for_workspace(rt.settings, lead["project_id"], workspace_id)[0]
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e.args[0]))

    updated = rt.storage.update_capi_lead_stage(
        lead_id,
        stage=payload.stage,
        value=payload.value,
        currency=payload.currency or "KZT",
    )
    capi_result = None
    if updated and payload.stage in ("qualified", "won"):
        capi_result = await capi_dashboard.dispatch_lead_capi_conversion(
            rt.settings, rt.storage, rt.http, project, updated, payload.stage
        )
        updated = rt.storage.get_capi_lead(lead_id) or updated
    return {"ok": True, "lead": updated, "capi": capi_result}


@app.get("/analytics/capi", dependencies=[Depends(require_token)])
async def analytics_capi_monitor(
    rt: Runtime = Depends(get_runtime),
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    status: str | None = None,
    limit: int = Query(default=200, ge=1, le=500),
) -> dict:
    """Раздел 3.4 ТЗ: лог отправок событий в Meta CAPI и причины ошибок."""
    if project_id:
        try:
            select_projects_for_workspace(rt.settings, project_id, workspace_id)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0]))
    return capi_dashboard.build_capi_monitor(
        rt.settings, rt.storage,
        project_id=project_id, workspace_id=workspace_id, date_from=date_from, date_to=date_to,
        status=status, limit=limit,
    )


@app.get("/analytics/capi/permissions", dependencies=[Depends(require_token)])
async def analytics_capi_permissions(
    rt: Runtime = Depends(get_runtime),
    project_id: str | None = None,
    workspace_id: str | None = None,
) -> dict:
    """Проверяет scope whatsapp_business_manage_events и наличие dataset/pixel/page ID без утечки токена."""
    try:
        projs = select_projects_for_workspace(rt.settings, project_id, workspace_id)
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e.args[0]))
    checks = [
        await capi.check_capi_permissions(rt.settings, rt.http, p)
        for p in projs
    ]
    return {"projects": checks}


@app.post("/onboarding/brief", dependencies=[Depends(require_onboarding_auth)])
async def onboarding_brief(
    payload: onboarding.OnboardingBrief,
    rt: Runtime = Depends(get_runtime),
) -> dict:
    """Запускает идемпотентный онбординг клиента по брифу (Drive + Sheets + Telegram + YAML)."""
    return await onboarding.run_onboarding(rt.settings, rt.storage, rt.http, payload)


@app.get("/onboarding/runs", dependencies=[Depends(require_token)])
async def onboarding_runs(rt: Runtime = Depends(get_runtime), limit: int = Query(default=20, le=100)) -> list[dict]:
    """История запусков онбординга из state.db."""
    return rt.storage.list_onboarding_runs(limit)


@app.get("/outbox", dependencies=[Depends(require_token)])
async def outbox(rt: Runtime = Depends(get_runtime), limit: int = Query(default=20, le=200)):
    """Последние исходящие сообщения (в MOCK_MODE — то, что ушло бы в Telegram)."""
    return rt.storage.recent_outbox(limit)


@app.get("/runs", dependencies=[Depends(require_token)])
async def runs(rt: Runtime = Depends(get_runtime), limit: int = Query(default=30, le=200)):
    """История запусков из state.db (со сводкой результата)."""
    return rt.storage.recent_runs(limit)


@app.get("/projects", dependencies=[Depends(require_token)])
async def projects(rt: Runtime = Depends(get_runtime), workspace_id: str | None = None):
    """Проекты из projects.yaml БЕЗ секретов — только что настроено и какие пороги."""
    out = []
    rows = (
        select_projects_for_workspace(rt.settings, workspace_id=workspace_id)
        if workspace_id
        else load_projects(rt.settings, only_enabled=False)
    )
    for p in rows:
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


class SettingsUpdate(BaseModel):
    """Параметры времени, часового пояса и Telegram, настраиваемые из UI."""
    timezone: str
    rnp_cron: str
    alerts_interval_minutes: int = Field(ge=1, le=1440)
    report_cron: str
    telegram_default_chat_id: str | None = None


class TelegramTestRequest(BaseModel):
    chat_id: str | None = None


@app.get("/settings", dependencies=[Depends(require_token)])
async def get_settings(rt: Runtime = Depends(get_runtime)) -> dict:
    """Текущие настройки часового пояса, расписания и Telegram."""
    s = rt.settings
    return {
        "timezone": s.timezone,
        "rnp_cron": s.rnp_cron,
        "alerts_interval_minutes": s.alerts_interval_minutes,
        "report_cron": s.report_cron,
        "scheduler_enabled": s.scheduler_enabled,
        "telegram_default_chat_id": s.telegram_default_chat_id or "",
        "telegram_token_set": bool(s.telegram_bot_token),
    }


@app.post("/settings", dependencies=[Depends(require_token)])
async def update_settings(payload: SettingsUpdate, rt: Runtime = Depends(get_runtime)) -> dict:
    """Обновляет часовой пояс, расписание задач и chat_id по умолчанию."""
    try:
        tz = ZoneInfo(payload.timezone)
    except Exception:
        raise HTTPException(status_code=422, detail=f"Неизвестный часовой пояс: {payload.timezone}")
    try:
        CronTrigger.from_crontab(payload.rnp_cron, timezone=tz)
        CronTrigger.from_crontab(payload.report_cron, timezone=tz)
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Некорректное расписание cron: {e}")

    chat_id = (payload.telegram_default_chat_id or "").strip() or None
    updates = {
        "timezone": payload.timezone,
        "rnp_cron": payload.rnp_cron,
        "alerts_interval_minutes": payload.alerts_interval_minutes,
        "report_cron": payload.report_cron,
        "telegram_default_chat_id": chat_id,
    }
    rt.settings = rt.settings.model_copy(update=updates)
    rt.storage.save_ui_settings(updates)
    if rt.scheduler:
        rt.scheduler.shutdown(wait=False)
        rt.scheduler = None
    if rt.settings.scheduler_enabled:
        rt.start_scheduler()
    return {
        **updates,
        "telegram_default_chat_id": chat_id or "",
        "scheduler_enabled": rt.settings.scheduler_enabled,
        "telegram_token_set": bool(rt.settings.telegram_bot_token),
    }


@app.get("/telegram/info", dependencies=[Depends(require_token)])
async def telegram_info(rt: Runtime = Depends(get_runtime)) -> dict:
    """Проверяет подключённого Telegram-бота через getMe."""
    token = rt.settings.telegram_bot_token
    if not token:
        return {"configured": False}
    try:
        r = await rt.http.get(f"https://api.telegram.org/bot{token}/getMe", timeout=10)
        data = r.json()
        if r.status_code == 200 and data.get("ok"):
            bot = data["result"]
            return {"configured": True, "ok": True, "username": bot.get("username"), "first_name": bot.get("first_name")}
        return {"configured": True, "ok": False, "error": data.get("description") or f"HTTP {r.status_code}"}
    except Exception as e:
        return {"configured": True, "ok": False, "error": f"{type(e).__name__}: ошибка соединения с Telegram API"}


@app.post("/telegram/test", dependencies=[Depends(require_token)])
async def telegram_test(payload: TelegramTestRequest, rt: Runtime = Depends(get_runtime)) -> dict:
    """Отправляет тестовое сообщение в Telegram для проверки прав бота и chat_id."""
    token = rt.settings.telegram_bot_token
    if not token:
        raise HTTPException(status_code=422, detail="TELEGRAM_BOT_TOKEN не задан в .env")
    chat_id = (payload.chat_id or rt.settings.telegram_default_chat_id or "").strip()
    if not chat_id:
        raise HTTPException(status_code=422, detail="Укажите chat_id")
    try:
        r = await rt.http.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={"chat_id": chat_id, "text": "Cool Traffic: тестовое сообщение (бот подключён)"},
            timeout=10,
        )
        data = r.json()
        if r.status_code == 200 and data.get("ok"):
            return {"ok": True, "chat_id": chat_id}
        raise HTTPException(status_code=400, detail=data.get("description") or f"Telegram API {r.status_code}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"{type(e).__name__}: ошибка соединения с Telegram API")


@app.get("/", include_in_schema=False)
async def index():
    """Веб-панель. Сама страница данных не содержит — всё грузится через API (с X-API-Key, если задан)."""
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/assets/medeo-sans.woff2", include_in_schema=False)
async def panel_font():
    """Шрифт панели (SIL OFL 1.1, лицензия рядом с файлом)."""
    return FileResponse(STATIC_DIR / "fonts" / "MedeoSansVariable.woff2", media_type="font/woff2",
                        headers={"Cache-Control": "public, max-age=604800"})
