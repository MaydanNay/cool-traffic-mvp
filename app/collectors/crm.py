"""Продажи / визиты / выручка из CRM: Altegio, amoCRM или mock."""
from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

import httpx

from app.config import Project, Settings

log = logging.getLogger(__name__)

ALTEGIO_URL = "https://api.alteg.io/api/v1"
AMO_WON_STATUS_ID = 142  # системный статус «Успешно реализовано»


@dataclass
class CrmDaily:
    records: int  # новые записи / сделки за день
    paid: int  # оплаты / состоявшиеся визиты / выигранные сделки
    revenue: float
    source: str


class CrmError(Exception):
    pass


async def fetch_crm_daily(
    project: Project, day: date, settings: Settings, http: httpx.AsyncClient
) -> CrmDaily | None:
    if settings.mock_mode:
        from app.mock_data import mock_crm_daily

        return mock_crm_daily(project, day)
    if project.crm_type == "mock":
        # Фейковые продажи/выручка в настоящей таблице клиента недопустимы: CRM-ячейки не трогаем,
        # а sync_rnp покажет предупреждение.
        raise CrmError("crm_type: mock работает только при MOCK_MODE=true — укажите altegio, amocrm или none")
    if project.crm_type == "none":
        return None
    if project.crm_type == "altegio":
        return await _altegio_daily(project, day, http)
    if project.crm_type == "amocrm":
        return await _amocrm_daily(project, day, settings, http)
    raise CrmError(f"Неизвестный crm_type: {project.crm_type}")


# ------------------------------------------------------------------ Altegio

async def _altegio_records(http: httpx.AsyncClient, project: Project, params: dict) -> list[dict]:
    headers = {
        "Accept": "application/vnd.api.v2+json",
        "Content-Type": "application/json",
        "Authorization": f"Bearer {project.crm_api_key}, User {project.crm_user_token}",
    }
    url = f"{ALTEGIO_URL}/records/{project.crm_company_id}"
    page, count, items = 1, 200, []
    while page <= 50:
        resp = await http.get(url, params={**params, "page": page, "count": count}, headers=headers, timeout=60)
        if resp.status_code != 200:
            raise CrmError(f"Altegio HTTP {resp.status_code}: {resp.text[:200]}")
        body = resp.json()
        if body.get("success") is False:
            raise CrmError(f"Altegio error: {body.get('meta')}")
        data = body.get("data") or []
        items.extend(data)
        if len(data) < count:
            break
        page += 1
    return items


async def _altegio_daily(project: Project, day: date, http: httpx.AsyncClient) -> CrmDaily:
    if not (project.crm_api_key and project.crm_user_token and project.crm_company_id):
        raise CrmError("Altegio: нужны crm_api_key (partner token), crm_user_token и crm_company_id")
    d = day.isoformat()
    # Записи, СОЗДАННЫЕ за день (≈ лиды, дошедшие до записи)
    created = await _altegio_records(http, project, {"c_start_date": d, "c_end_date": d})
    # Визиты, СОСТОЯВШИЕСЯ за день (attendance = 1 «клиент пришёл») → оплаты и выручка
    visits = await _altegio_records(http, project, {"start_date": d, "end_date": d})

    created = [r for r in created if not r.get("deleted")]
    came = [r for r in visits if not r.get("deleted") and r.get("attendance") == 1]
    revenue = 0.0
    for r in came:
        for s in r.get("services") or []:
            revenue += float(s.get("cost") or 0)
    return CrmDaily(records=len(created), paid=len(came), revenue=round(revenue, 2), source="altegio")


# ------------------------------------------------------------------ amoCRM

async def _amo_leads(http: httpx.AsyncClient, project: Project, params: dict) -> list[dict]:
    url = f"https://{project.crm_domain}/api/v4/leads"
    headers = {"Authorization": f"Bearer {project.crm_api_key}"}
    page, items = 1, []
    while page <= 50:
        resp = await http.get(url, params={**params, "page": page, "limit": 250}, headers=headers, timeout=60)
        if resp.status_code == 204:  # amoCRM так отвечает на пустую выборку
            break
        if resp.status_code != 200:
            raise CrmError(f"amoCRM HTTP {resp.status_code}: {resp.text[:200]}")
        leads = (resp.json().get("_embedded") or {}).get("leads") or []
        items.extend(leads)
        if len(leads) < 250:
            break
        page += 1
    if project.crm_pipeline_id:
        items = [lead for lead in items if lead.get("pipeline_id") == project.crm_pipeline_id]
    return items


async def _amocrm_daily(project: Project, day: date, settings: Settings, http: httpx.AsyncClient) -> CrmDaily:
    if not (project.crm_api_key and project.crm_domain):
        raise CrmError("amoCRM: нужны crm_api_key (long-lived token) и crm_domain")
    start = datetime.combine(day, time.min, tzinfo=settings.tz)
    ts_from = int(start.timestamp())
    ts_to = int((start + timedelta(days=1)).timestamp()) - 1
    created = await _amo_leads(
        http, project, {"filter[created_at][from]": ts_from, "filter[created_at][to]": ts_to}
    )
    closed = await _amo_leads(
        http, project, {"filter[closed_at][from]": ts_from, "filter[closed_at][to]": ts_to}
    )
    won = [lead for lead in closed if lead.get("status_id") == AMO_WON_STATUS_ID]
    revenue = sum(float(lead.get("price") or 0) for lead in won)
    return CrmDaily(records=len(created), paid=len(won), revenue=round(revenue, 2), source="amocrm")
