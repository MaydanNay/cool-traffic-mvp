"""Еженедельная выгрузка топ-объявлений и связок из Meta Ads (База связок и креативов)."""
from __future__ import annotations

import csv
import io
import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any

import httpx

from app import attribution
from app.collectors.meta import MetaAPIError, get_meta_client
from app.config import Project, Settings, select_projects
from app.storage import Storage

log = logging.getLogger(__name__)

NOTION_API_URL = "https://api.notion.com/v1/pages"
NOTION_VERSION = "2022-06-28"
_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def default_week_range(settings: Settings, end_date: date | None = None) -> tuple[date, date]:
    """Возвращает период (since, until) за последнюю завершённую неделю (по умолчанию 7 дней до вчера)."""
    until = end_date or (datetime.now(settings.tz).date() - timedelta(days=1))
    since = until - timedelta(days=max(1, settings.playbooks_lookback_days) - 1)
    return since, until


def compute_ad_metrics(
    raw: dict[str, Any],
    *,
    revenue: float = 0.0,
) -> dict[str, Any]:
    """Вычисляет CTR, CPL, ROAS, ROMI и интегральный score для ранжирования объявления."""
    spend = round(float(raw.get("spend") or 0.0), 2)
    impressions = int(raw.get("impressions") or 0)
    clicks = int(raw.get("clicks") or 0)
    leads = int(raw.get("leads") or 0)
    rev = round(float(revenue or 0.0), 2)

    ctr = round((clicks / impressions) * 100, 2) if impressions > 0 else 0.0
    cpl = round(spend / leads, 2) if leads > 0 else None
    roas = round(rev / spend, 2) if spend > 0 and rev > 0 else None
    romi = round(((rev - spend) / spend) * 100, 2) if spend > 0 and rev > 0 else None

    # Интегральный скор: приоритет ROMI (если есть выручка), иначе лиды и эффективность CPL/CTR
    if romi is not None:
        score = round(1000.0 + romi + leads * 10.0 + ctr * 5.0, 2)
    elif leads > 0:
        cpl_bonus = max(0.0, 500.0 - (cpl or 500.0) * 0.1)
        score = round(leads * 50.0 + cpl_bonus + ctr * 10.0, 2)
    else:
        score = round(ctr * 5.0, 2)

    return {
        **raw,
        "spend": spend,
        "impressions": impressions,
        "clicks": clicks,
        "leads": leads,
        "ctr": ctr,
        "cpl": cpl,
        "revenue": rev,
        "roas": roas,
        "romi": romi,
        "score": score,
    }


def select_top_creatives(
    rows: list[dict[str, Any]],
    *,
    top_n: int = 10,
    min_spend: float = 0.0,
    min_leads: int = 0,
) -> list[dict[str, Any]]:
    """Фильтрует и сортирует топ-объявления по score (с fallback, если по min_leads пусто)."""
    filtered = [
        r for r in rows
        if float(r.get("spend") or 0.0) >= min_spend and int(r.get("leads") or 0) >= min_leads
    ]
    if not filtered and min_leads > 0:
        filtered = [r for r in rows if float(r.get("spend") or 0.0) >= min_spend]
    ranked = sorted(
        filtered,
        key=lambda r: (
            -float(r.get("score") or 0.0),
            -int(r.get("leads") or 0),
            float(r.get("cpl") if r.get("cpl") is not None else 1e12),
            -float(r.get("ctr") or 0.0),
            str(r.get("ad_id") or ""),
        ),
    )
    return ranked[: max(1, top_n)]


async def _push_to_notion(
    http: httpx.AsyncClient,
    token: str,
    database_id: str,
    item: dict[str, Any],
    existing_page_id: str | None = None,
) -> str | None:
    """Создаёт или обновляет (PATCH) страницу в базе Notion для связки/креатива."""
    title = f"{item.get('ad_name') or item['ad_id']} ({item['project_id']})"
    properties: dict[str, Any] = {
        "Name": {"title": [{"text": {"content": title[:180]}}]},
        "Project": {"rich_text": [{"text": {"content": str(item["project_id"])}}]},
        "Ad ID": {"rich_text": [{"text": {"content": str(item["ad_id"])}}]},
        "Niche": {"rich_text": [{"text": {"content": str(item.get("niche") or "")[:180]}}]},
        "Offer": {"rich_text": [{"text": {"content": str(item.get("offer") or "")[:300]}}]},
        "Audience": {"rich_text": [{"text": {"content": str(item.get("audience") or "")[:300]}}]},
        "Spend": {"number": float(item.get("spend") or 0.0)},
        "Leads": {"number": int(item.get("leads") or 0)},
        "CTR": {"number": float(item.get("ctr") or 0.0)},
    }
    if item.get("cpl") is not None:
        properties["CPL"] = {"number": float(item["cpl"])}
    if item.get("romi") is not None:
        properties["ROMI"] = {"number": float(item["romi"])}
    if item.get("preview_url"):
        properties["Preview URL"] = {"url": str(item["preview_url"])}

    headers = {
        "Authorization": f"Bearer {token}",
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json",
    }
    if existing_page_id:
        resp = await http.patch(
            f"{NOTION_API_URL}/{existing_page_id}",
            headers=headers,
            json={"properties": properties},
            timeout=30,
        )
    else:
        resp = await http.post(
            NOTION_API_URL,
            headers=headers,
            json={"parent": {"database_id": database_id}, "properties": properties},
            timeout=30,
        )
    if resp.status_code not in (200, 201):
        raise RuntimeError(f"Notion API {resp.status_code}: {resp.text[:200]}")
    data = resp.json()
    return data.get("id") or existing_page_id


async def sync_playbooks(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    *,
    end_date: date | None = None,
    project_id: str | None = None,
    top_n: int | None = None,
    sync_notion: bool = False,
) -> dict[str, Any]:
    """Еженедельная выгрузка топ-объявлений из Meta Ads в creative_playbooks (и опц. в Notion)."""
    since, until = default_week_range(settings, end_date)
    limit_n = top_n or settings.playbooks_top_n
    fetched_at = datetime.now(timezone.utc).isoformat(timespec="seconds")

    projects_res: dict[str, Any] = {}
    errors: dict[str, str] = {}
    skipped: dict[str, str] = {}

    for project in select_projects(settings, project_id):
        if not project.features.playbooks:
            skipped[project.project_id] = "disabled"
            continue

        try:
            meta = get_meta_client(project, settings, http)
            raw_ads = await meta.ad_insights_with_creatives(
                project.meta_ad_account_id or project.project_id,
                since,
                until,
                project.lead_action_types,
            )
        except (ValueError, MetaAPIError) as e:
            errors[project.project_id] = str(e)
            log.warning("Playbooks [%s]: ошибка Meta API — %s", project.project_id, e)
            continue
        except Exception as e:
            errors[project.project_id] = f"{type(e).__name__}: {e}"
            log.exception("Playbooks [%s]: непредвиденная ошибка", project.project_id)
            continue

        # Подтягиваем выручку из сквозной аналитики по ad_id, если она есть
        revenue_by_ad: dict[str, float] = {}
        try:
            attr = attribution.build_attribution_summary(storage, project.project_id)
            for row in attr.get("by_ad") or []:
                if row.get("key") and row["key"] != "unknown":
                    revenue_by_ad[str(row["key"])] = float(row.get("revenue") or 0.0)
        except Exception:
            revenue_by_ad = {}

        enriched = [
            compute_ad_metrics(r, revenue=revenue_by_ad.get(str(r.get("ad_id")), 0.0))
            for r in raw_ads
        ]
        top_items = select_top_creatives(
            enriched,
            top_n=limit_n,
            min_spend=project.alert_rules.min_spend,
        )

        saved_count = 0
        notion_synced = 0
        notion_db = project.notion_database_id or settings.notion_playbooks_database_id
        notion_tok = settings.notion_api_token

        for item in top_items:
            record = {
                "project_id": project.project_id,
                "workspace_id": project.workspace_id,
                "ad_id": item["ad_id"],
                "ad_name": item.get("ad_name"),
                "campaign_id": item.get("campaign_id"),
                "campaign_name": item.get("campaign_name"),
                "adset_id": item.get("adset_id"),
                "adset_name": item.get("adset_name"),
                "creative_id": item.get("creative_id"),
                "niche": project.niche or project.name,
                "offer": item.get("offer"),
                "audience": item.get("audience"),
                "spend": item["spend"],
                "impressions": item["impressions"],
                "clicks": item["clicks"],
                "leads": item["leads"],
                "ctr": item["ctr"],
                "cpl": item["cpl"],
                "revenue": item["revenue"],
                "roas": item["roas"],
                "romi": item["romi"],
                "score": item["score"],
                "preview_url": item.get("preview_url"),
                "copy_text": item.get("copy_text"),
                "period_from": since.isoformat(),
                "period_to": until.isoformat(),
                "fetched_at": fetched_at,
                "raw_json": item,
            }
            storage.upsert_creative_playbook(record)
            saved_count += 1

            if sync_notion and notion_tok and notion_db:
                if settings.dry_run or settings.mock_mode:
                    notion_synced += 1
                else:
                    try:
                        existing_page_id = storage.get_playbook_notion_page_id(
                            project.project_id,
                            item["ad_id"],
                            since.isoformat(),
                            until.isoformat(),
                        )
                        page_id = await _push_to_notion(
                            http, notion_tok, notion_db, record, existing_page_id=existing_page_id
                        )
                        if page_id:
                            storage.set_playbook_notion_page_id(
                                project.project_id,
                                item["ad_id"],
                                since.isoformat(),
                                until.isoformat(),
                                page_id,
                            )
                            notion_synced += 1
                    except Exception as ne:
                        log.warning("Playbooks [%s]: ошибка синка в Notion для %s — %s",
                                    project.project_id, item["ad_id"], ne)

        projects_res[project.project_id] = {
            "period_from": since.isoformat(),
            "period_to": until.isoformat(),
            "fetched": len(raw_ads),
            "saved": saved_count,
            "notion_synced": notion_synced,
        }

    return {
        "period_from": since.isoformat(),
        "period_to": until.isoformat(),
        "projects": projects_res,
        "skipped": skipped,
        "errors": errors,
    }


def _safe_csv_cell(value: Any) -> str:
    """Нейтрализует CSV-инъекции (формулы Excel/Sheets, начинающиеся с =, +, -, @)."""
    text = "" if value is None else str(value)
    if text.startswith(_CSV_FORMULA_PREFIXES):
        return "'" + text
    return text


CSV_COLUMNS = [
    "project_id",
    "workspace_id",
    "niche",
    "period_from",
    "period_to",
    "ad_id",
    "ad_name",
    "campaign_id",
    "creative_id",
    "offer",
    "audience",
    "spend",
    "impressions",
    "clicks",
    "leads",
    "ctr",
    "cpl",
    "revenue",
    "roas",
    "romi",
    "score",
    "preview_url",
    "copy_text",
    "fetched_at",
]


def export_playbooks_csv(items: list[dict[str, Any]]) -> str:
    """Формирует CSV-выгрузку базы связок и креативов для Mimora Research."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(CSV_COLUMNS)
    for item in items:
        writer.writerow([_safe_csv_cell(item.get(col)) for col in CSV_COLUMNS])
    return buf.getvalue()
