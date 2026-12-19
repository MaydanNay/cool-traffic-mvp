"""Задача sync_rnp: Meta + CRM по дням → строки листа «РНП» (идемпотентно по дате).

По умолчанию пересинхронизируются последние RNP_LOOKBACK_DAYS дней (до вчера включительно):
* Meta досчитывает конверсии задним числом (атрибуция), CRM дописывает оплаты позже;
* если один из прошлых запусков упал или сервис был выключен — день дозаполнится сам.
Снимок статусов кабинета (активные кампании / отклонённые объявления) пишется только
в самый свежий день, чтобы не перезаписывать историю текущим состоянием.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timedelta

import httpx

from app.collectors.crm import fetch_crm_daily
from app.collectors.meta import get_meta_client
from app.config import Project, Settings, select_projects
from app.sheets import build_rnp_row, open_rnp_sheet, upsert_rnp_rows
from app.storage import Storage

log = logging.getLogger(__name__)


async def sync_project(project: Project, days: list[date], settings: Settings, http: httpx.AsyncClient) -> dict:
    warnings: list[str] = []
    meta = get_meta_client(project, settings, http)
    acc = project.meta_ad_account_id or ""
    meta_by_day = await meta.daily_range(acc, days[0], days[-1], project.lead_action_types)

    try:
        status = await meta.account_status(acc)
    except Exception as e:  # статусы — не критично для РНП
        status = None
        warnings.append(f"статусы кабинета недоступны: {e}")

    now = datetime.now(settings.tz)
    # Снимок статусов — только для свежего дня: ручной пересинк старой даты не должен писать в неё
    # сегодняшнее число кампаний/отклонённых объявлений.
    snapshot_day = days[-1] if days[-1] >= now.date() - timedelta(days=1) else None
    rows = []
    for day in days:
        try:
            crm = await fetch_crm_daily(project, day, settings, http)
        except Exception as e:  # CRM упала — пишем данные Meta, CRM-ячейки не трогаем
            crm = None
            warnings.append(f"CRM за {day}: {e}")
        rows.append(build_rnp_row(day, meta_by_day[day], crm, status if day == snapshot_day else None, now))

    if settings.dry_run and not settings.mock_mode:
        log.info("[DRY_RUN] %s: строки РНП не записаны: %s", project.project_id, rows)
        return {"rows": [{"date": r["date"], "action": "dry_run", "data": r} for r in rows], "warnings": warnings}

    backend = await open_rnp_sheet(settings, project)
    written = await asyncio.to_thread(upsert_rnp_rows, backend, rows)
    data_by_date = {r["date"]: r for r in rows}
    for w in written:
        w["data"] = data_by_date[w["date"]]
        log.info("РНП %s за %s: %s (строка %s)", project.project_id, w["date"], w["action"], w["row"])
    return {"rows": written, "warnings": warnings}


async def sync_rnp(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    target_date: date | None = None,
    project_id: str | None = None,
) -> dict:
    if target_date:
        days = [target_date]
    else:
        yesterday = datetime.now(settings.tz).date() - timedelta(days=1)
        days = [yesterday - timedelta(days=i) for i in range(settings.rnp_lookback_days - 1, -1, -1)]
    results, errors, skipped = {}, {}, {}
    for project in select_projects(settings, project_id):
        if not project.features.rnp:
            log.info("sync_rnp: %s skipped (feature disabled: rnp)", project.project_id)
            skipped[project.project_id] = "feature disabled"
            continue
        try:
            results[project.project_id] = await sync_project(project, days, settings, http)
        except Exception as e:
            log.exception("sync_rnp: ошибка проекта %s", project.project_id)
            errors[project.project_id] = f"{type(e).__name__}: {e}"
    return {"dates": [d.isoformat() for d in days], "projects": results, "errors": errors, "skipped": skipped}
