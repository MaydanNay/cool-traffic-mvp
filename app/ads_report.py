"""Экран «Реклама»: кампании, группы и объявления Meta вместе с квал. лидами и продажами.

Заявка из WhatsApp или Instagram знает только ad_id, поэтому группу и кампанию для неё находим
по дереву объявлений кабинета. Считаем когортой: продажи относятся к дате обращения лида.
"""
from __future__ import annotations

import asyncio
import time as time_module
from collections import defaultdict
from datetime import date
from typing import Any

import httpx

from app.capi_dashboard import DISPLAY_CURRENCY, _default_range, _leads_in_range, ensure_mock_leads_seeded
from app.collectors.meta import get_meta_client
from app.config import Project, Settings, select_projects_for_workspace
from app.fx import rate_to_kzt
from app.storage import Storage

LEVELS = ("campaign", "adset", "ad")
CACHE_TTL_SECONDS = 300
MAX_PARALLEL_PROJECTS = 3

_meta_cache: dict[tuple, tuple[float, dict[str, Any]]] = {}


def _ratio(num: float, den: float, scale: float = 1, digits: int = 2) -> float | None:
    return round(num / den * scale, digits) if den > 0 else None


def with_ratios(row: dict[str, Any]) -> dict[str, Any]:
    """Добавляет производные показатели. None означает «посчитать нельзя», а не ноль."""
    spend, clicks, leads = row["spend"], row["clicks"], row["leads"]
    return {
        **row,
        "ctr": _ratio(clicks, row["impressions"], 100),
        "cpc": _ratio(spend, clicks),
        "lead_rate": _ratio(leads, clicks, 100, 1),
        "cpl": _ratio(spend, leads),
        "qualified_rate": _ratio(row["qualified"], leads, 100, 1),
        "cpql": _ratio(spend, row["qualified"]),
        "purchase_rate": _ratio(row["purchases"], row["qualified"], 100, 1),
        "cac": _ratio(spend, row["purchases"]),
        "avg_check": _ratio(row["revenue"], row["purchases"]),
        "roas": _ratio(row["revenue"], spend),
    }


def _sales(leads: list[dict]) -> dict[str, Any]:
    won = [l for l in leads if l.get("stage") == "won"]
    return {
        "qualified": sum(1 for l in leads if l.get("stage") in ("qualified", "won")),
        "purchases": len(won),
        "revenue": round(sum(float(l.get("value") or 0) for l in won), 2),
    }


def _is_ad_lead(lead: dict) -> bool:
    return bool(
        lead.get("ad_id") or lead.get("campaign_id") or lead.get("ctwa_clid")
        or lead.get("source") == "meta_leadgen"
    )


async def _load_meta(
    settings: Settings, http: httpx.AsyncClient, project: Project, since: date, until: date, refresh: bool
) -> dict[str, Any]:
    account = project.meta_ad_account_id or ""
    if not account and not settings.mock_mode:
        raise ValueError("не указан рекламный кабинет Meta")
    key = (settings.mock_mode, project.project_id, account, since, until, tuple(project.lead_action_types))
    cached = _meta_cache.get(key)
    now = time_module.monotonic()
    if cached and not refresh and now - cached[0] < CACHE_TTL_SECONDS:
        return cached[1]

    meta = get_meta_client(project, settings, http)
    currency = await meta.account_currency(account)
    fx = await rate_to_kzt(settings, http, currency, until)
    types = project.lead_action_types
    results = await asyncio.gather(
        meta.level_insights(account, "account", since, until, types),
        *(meta.level_insights(account, level, since, until, types) for level in LEVELS),
        *(meta.level_objects(account, level, currency) for level in LEVELS),
    )
    data = {
        "fx": fx,
        "account": results[0],
        "insights": dict(zip(LEVELS, results[1:4])),
        "objects": dict(zip(LEVELS, results[4:7])),
    }
    for old in [k for k, (at, _) in _meta_cache.items() if now - at >= CACHE_TTL_SECONDS]:
        del _meta_cache[old]
    _meta_cache[key] = (now, data)
    return data


def _daily_budget(level: str, obj: dict, adsets_by_campaign: dict[str, list[dict]]) -> tuple[float | None, str | None]:
    """Бюджет задаётся либо на кампании, либо на группах. Возвращает сумму и откуда она."""
    if level == "ad":
        return None, None
    if obj.get("daily_budget"):
        return obj["daily_budget"], "own"
    if obj.get("lifetime_budget"):
        return None, "lifetime"
    if level == "campaign":
        budgets = [
            a["daily_budget"] for a in adsets_by_campaign.get(obj["id"], [])
            if a.get("daily_budget") and a.get("own_status") == "ACTIVE"
        ]
        return (sum(budgets), "adsets") if budgets else (None, None)
    return None, "campaign"


def _project_rows(project: Project, meta: dict[str, Any], leads: list[dict]) -> tuple[dict[str, list[dict]], int]:
    """Строки по уровням и число лидов, для которых кампании в кабинете нет."""
    rate = meta["fx"]["rate"]
    insights, objects = meta["insights"], meta["objects"]

    parents: dict[str, dict[str, str]] = {}
    for row in (*objects["ad"], *insights["ad"]):
        parents[row["id"]] = {"adset": row.get("adset_id") or "", "campaign": row.get("campaign_id") or ""}

    grouped: dict[str, dict[str, list[dict]]] = {level: defaultdict(list) for level in LEVELS}
    for lead in leads:
        ad_id = str(lead.get("ad_id") or "")
        parent = parents.get(ad_id, {})
        grouped["ad"][ad_id].append(lead)
        grouped["adset"][parent.get("adset", "")].append(lead)
        grouped["campaign"][parent.get("campaign") or str(lead.get("campaign_id") or "")].append(lead)

    adsets_by_campaign: dict[str, list[dict]] = defaultdict(list)
    for adset in objects["adset"]:
        adsets_by_campaign[adset.get("campaign_id") or ""].append(adset)

    out: dict[str, list[dict]] = {}
    for level in LEVELS:
        stats = {r["id"]: r for r in insights[level]}
        objs = {o["id"]: o for o in objects[level]}
        # Кроме показанных за период берём активные без показов и те, по которым есть лиды
        ids = list(stats) + [
            i for i, o in objs.items() if i not in stats and (o.get("status") == "ACTIVE" or grouped[level].get(i))
        ]
        rows = []
        for obj_id in ids:
            s, o = stats.get(obj_id, {}), objs.get(obj_id, {"id": obj_id})
            own_leads = grouped[level].get(obj_id, [])
            budget, scope = _daily_budget(level, o, adsets_by_campaign)
            rows.append(with_ratios({
                "id": obj_id,
                "project_id": project.project_id,
                "project_name": project.name,
                "campaign_id": obj_id if level == "campaign" else s.get("campaign_id") or o.get("campaign_id") or "",
                "adset_id": obj_id if level == "adset" else s.get("adset_id") or o.get("adset_id") or "",
                "name": s.get("name") or o.get("name") or obj_id,
                "status": o.get("status"),
                "daily_budget": round(budget * rate, 2) if budget else None,
                "budget_scope": scope,
                "spend": round(float(s.get("spend") or 0) * rate, 2),
                "impressions": s.get("impressions") or 0,
                "reach": s.get("reach") or 0,
                "clicks": s.get("clicks") or 0,
                "leads": max(s.get("leads") or 0, len(own_leads)),
                **_sales(own_leads),
            }))
        out[level] = rows
    shown = {row["id"] for row in out["campaign"]}
    return out, sum(len(group) for key, group in grouped["campaign"].items() if key not in shown)


async def build_ads_report(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    *,
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    refresh: bool = False,
) -> dict[str, Any]:
    since, until = _default_range(settings, date_from, date_to)
    projects = select_projects_for_workspace(settings, project_id, workspace_id)
    ensure_mock_leads_seeded(settings, storage, projects)
    gate = asyncio.Semaphore(MAX_PARALLEL_PROJECTS)

    async def load(project: Project) -> dict[str, Any] | Exception:
        async with gate:
            try:
                return await _load_meta(settings, http, project, since, until, refresh)
            except Exception as e:  # сбой одного кабинета не должен прятать остальные
                return e

    loaded = await asyncio.gather(*(load(p) for p in projects))

    total = {k: 0 for k in ("spend", "impressions", "clicks", "leads", "qualified", "purchases", "revenue")}
    other = {"leads": 0, "purchases": 0, "revenue": 0.0}
    unplaced = 0  # есть в итогах, но кампании нет в кабинете: удалена, в архиве или неизвестна
    foreign: dict[str, dict[str, Any]] = {}  # продажи не в тенге: сложены как есть, экран предупреждает
    rows: dict[str, list[dict]] = {level: [] for level in LEVELS}
    rates: dict[str, dict] = {}
    errors: list[dict[str, str]] = []

    for project, meta in zip(projects, loaded):
        if isinstance(meta, Exception):
            # Проект целиком не попадает в итоги: продажи без расхода завысили бы ROAS
            errors.append({
                "project_id": project.project_id,
                "project_name": project.name,
                "error": str(meta) or type(meta).__name__,
            })
            continue
        all_leads = _leads_in_range(storage, project.project_id, since, until, settings.tz)
        ad_leads = [l for l in all_leads if _is_ad_lead(l)]
        organic = _sales([l for l in all_leads if not _is_ad_lead(l)])
        other["leads"] += len(all_leads) - len(ad_leads)
        other["purchases"] += organic["purchases"]
        other["revenue"] = round(other["revenue"] + organic["revenue"], 2)

        fx = meta["fx"]
        if fx["currency"] != DISPLAY_CURRENCY:
            rates[fx["currency"]] = fx
        account = meta["account"][0] if meta["account"] else {}
        total["spend"] = round(total["spend"] + float(account.get("spend") or 0) * fx["rate"], 2)
        total["impressions"] += account.get("impressions") or 0
        total["clicks"] += account.get("clicks") or 0
        total["leads"] += max(account.get("leads") or 0, len(ad_leads))
        for key, value in _sales(ad_leads).items():
            total[key] = round(total[key] + value, 2)
        for lead in ad_leads:
            code = (lead.get("currency") or DISPLAY_CURRENCY).upper()
            if lead.get("stage") == "won" and float(lead.get("value") or 0) > 0 and code != DISPLAY_CURRENCY:
                bucket = foreign.setdefault(code, {"currency": code, "purchases": 0, "revenue": 0.0})
                bucket["purchases"] += 1
                bucket["revenue"] = round(bucket["revenue"] + float(lead["value"]), 2)
        project_rows, lost = _project_rows(project, meta, ad_leads)
        unplaced += lost
        for level, level_rows in project_rows.items():
            rows[level].extend(level_rows)

    for level_rows in rows.values():
        level_rows.sort(key=lambda r: (-r["spend"], -r["leads"], r["name"]))
    return {
        "currency": DISPLAY_CURRENCY,
        "period": {"from": since.isoformat(), "to": until.isoformat()},
        "mock": settings.mock_mode,
        "projects_count": len(projects),  # сколько кабинетов опрошено, включая сбойные
        "totals": with_ratios(total),
        "other": other,
        "unplaced_leads": unplaced,
        "foreign_sales": list(foreign.values()),
        "rates": list(rates.values()),
        "campaigns": rows["campaign"],
        "adsets": rows["adset"],
        "ads": rows["ad"],
        "errors": errors,
    }
