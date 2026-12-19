"""Задача sync_rnp: Meta + CRM за день → строка листа «РНП» (идемпотентно по дате)."""
from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timedelta

import httpx

from app.collectors.crm import fetch_crm_daily
from app.collectors.meta import get_meta_client
from app.config import Project, Settings, select_projects
from app.sheets import build_rnp_row, open_rnp_sheet, upsert_rnp_row
from app.storage import Storage

log = logging.getLogger(__name__)


async def sync_project(project: Project, day: date, settings: Settings, http: httpx.AsyncClient) -> dict:
    warnings: list[str] = []
    meta = get_meta_client(project, settings, http)
    daily = await meta.daily_insights(project.meta_ad_account_id or "", day, project.lead_action_types)

    try:
        status = await meta.account_status(project.meta_ad_account_id or "")
    except Exception as e:  # статусы — не критично для РНП
        status = None
        warnings.append(f"статусы кабинета недоступны: {e}")

    try:
        crm = await fetch_crm_daily(project, day, settings, http)
    except Exception as e:  # CRM упала — пишем хотя бы данные Meta
        crm = None
        warnings.append(f"CRM недоступна: {e}")

    row = build_rnp_row(day, daily, crm, status, datetime.now(settings.tz))

    if settings.dry_run and not settings.mock_mode:
        log.info("[DRY_RUN] %s: строка РНП не записана: %s", project.project_id, row)
        return {"action": "dry_run", "row": row, "warnings": warnings}

    backend = await open_rnp_sheet(settings, project)
    res = await asyncio.to_thread(upsert_rnp_row, backend, row)
    log.info("РНП %s за %s: %s (строка %s)", project.project_id, day, res["action"], res["row"])
    return {**res, "data": row, "warnings": warnings}


async def sync_rnp(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    target_date: date | None = None,
    project_id: str | None = None,
) -> dict:
    day = target_date or (datetime.now(settings.tz).date() - timedelta(days=1))
    results, errors = {}, {}
    for project in select_projects(settings, project_id):
        try:
            results[project.project_id] = await sync_project(project, day, settings, http)
        except Exception as e:
            log.exception("sync_rnp: ошибка проекта %s", project.project_id)
            errors[project.project_id] = f"{type(e).__name__}: {e}"
    return {"date": day.isoformat(), "projects": results, "errors": errors}
