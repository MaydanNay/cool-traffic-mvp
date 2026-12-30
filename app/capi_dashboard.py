"""Движок 4-го продукта «Сквозная аналитика и Meta CAPI».

Объединяет проекты с CRM и без CRM:
- единая база заявок (capi_leads) с 7-дневным окном атрибуции;
- дедуплицированная отправка событий qualified_lead / purchase в Meta CAPI;
- 4 агрегации под 4 раздела ТЗ: Дашборд, Креативы и ROI, Лиды, Отправка в Meta (CAPI).
"""
from __future__ import annotations

import logging
import time as monotonic_time
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Literal
from zoneinfo import ZoneInfo

import httpx

from app.attribution import hash_phone
from app.capi import ig_sid_from_external_id, is_already_delivered, send_capi_event
from app.collectors.meta import get_meta_client
from app.config import Project, Settings, select_projects_for_workspace
from app.fx import rate_to_kzt
from app.storage import Storage

log = logging.getLogger(__name__)

ATTRIBUTION_WINDOW_DAYS = 7
DISPLAY_CURRENCY = "KZT"
VALID_STAGES = ("new", "in_progress", "qualified", "won", "lost")
PREVIEW_CACHE_TTL_SEC = 24 * 3600

_preview_cache: dict[tuple[str, str], tuple[float, str]] = {}

REGION_ALIASES: dict[str, str] = {
    "almaty": "Алматы",
    "almaty region": "Алматы",
    "almaty province": "Алматы",
    "алматы": "Алматы",
    "алматинская область": "Алматы",
    "astana": "Астана",
    "nur-sultan": "Астана",
    "nursultan": "Астана",
    "астана": "Астана",
    "нур-султан": "Астана",
    "shymkent": "Шымкент",
    "шымкент": "Шымкент",
    "karaganda": "Караганда",
    "karagandy": "Караганда",
    "караганда": "Караганда",
    "atyrau": "Атырау",
    "атырау": "Атырау",
    "aktobe": "Актобе",
    "актобе": "Актобе",
    "aktau": "Актау",
    "mangystau": "Актау",
    "актау": "Актау",
    "pavlodar": "Павлодар",
    "павлодар": "Павлодар",
    "kostanay": "Костанай",
    "костанай": "Костанай",
    "semey": "Семей",
    "семей": "Семей",
    "oskemen": "Усть-Каменогорск",
    "ust-kamenogorsk": "Усть-Каменогорск",
    "усть-каменогорск": "Усть-Каменогорск",
}


def normalize_region_name(raw: str | None) -> str:
    """Приводит англоязычные/разные написания регионов к единому каноническому названию."""
    text = (raw or "").strip()
    if not text:
        return "Не указан"
    return REGION_ALIASES.get(text.lower(), text)


def _sale_date(lead: dict[str, Any], tz: ZoneInfo) -> str | None:
    """Возвращает дату оплаты (closed_at) или fallback на created_at в часовом поясе сервиса."""
    dt = _parse_iso(lead.get("closed_at") or lead.get("created_at"))
    if dt is None:
        return None
    return dt.astimezone(tz).date().isoformat()


def _lead_created_date(lead: dict[str, Any], tz: ZoneInfo) -> str | None:
    dt = _parse_iso(lead.get("created_at"))
    if dt is None:
        return None
    return dt.astimezone(tz).date().isoformat()


def _safe_roi_pct_with_margin(revenue: float, spend: float, gross_margin_pct: float | None = None) -> float:
    if spend <= 0:
        return 0.0
    if gross_margin_pct is not None and gross_margin_pct > 0:
        gross_profit = revenue * (gross_margin_pct / 100.0)
        return round(((gross_profit - spend) / spend) * 100, 1)
    return round(((revenue - spend) / spend) * 100, 1)

STAGE_LABELS = {
    "new": "Новый лид",
    "in_progress": "В работе",
    "qualified": "Квалифицированный лид",
    "won": "Продажа",
    "lost": "Отказ",
}


def _parse_iso(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _default_range(settings: Settings, date_from: date | None, date_to: date | None) -> tuple[date, date]:
    until = date_to or datetime.now(settings.tz).date()
    since = date_from or (until - timedelta(days=13))
    if since > until:
        since, until = until, since
    return since, until


def is_within_attribution_window(
    lead_created_at: str | None,
    event_time: datetime | None = None,
    window_days: int = ATTRIBUTION_WINDOW_DAYS,
) -> bool:
    """Проверяет, попадает ли событие в 7-дневное окно атрибуции после обращения по рекламе."""
    created_dt = _parse_iso(lead_created_at)
    if created_dt is None:
        return True
    ref_dt = (event_time or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return (ref_dt - created_dt) <= timedelta(days=window_days)


def _safe_div(num: float, den: float) -> float | None:
    if den <= 0:
        return None
    return round(num / den, 2)


def _safe_roi_pct(revenue: float, spend: float) -> float:
    if spend <= 0:
        return 0.0
    return round(((revenue - spend) / spend) * 100, 1)


def _build_four_stage_funnel(
    leads: list[dict],
    spend: float,
    meta_leads_fallback: int = 0,
    *,
    won_override: int | None = None,
) -> list[dict[str, Any]]:
    """Строит 4 ключевых этапа воронки продаж со стоимостью достижения каждого этапа."""
    stage_won = won_override if won_override is not None else sum(1 for l in leads if l.get("stage") == "won")
    stage_qualified = max(
        sum(1 for l in leads if l.get("stage") in ("qualified", "won")),
        stage_won,
    )
    stage_in_progress = max(
        sum(1 for l in leads if l.get("stage") in ("in_progress", "qualified", "won")),
        stage_qualified,
    )
    stage_new = max(len(leads), meta_leads_fallback, stage_in_progress)

    raw_stages = [
        ("new", "Обращение / Лид", stage_new),
        ("in_progress", "В работе", stage_in_progress),
        ("qualified", "Квалифицированный лид", stage_qualified),
        ("won", "Продажа", stage_won),
    ]
    out: list[dict[str, Any]] = []
    base = max(stage_new, 0)
    for key, label, count in raw_stages:
        conv_pct = round((count / base) * 100, 1) if base > 0 else 0.0
        cost = round(spend / count, 2) if count > 0 and spend > 0 else None
        out.append({
            "key": key,
            "label": label,
            "count": count,
            "cost": cost,
            "conversion_pct": conv_pct,
            "currency": DISPLAY_CURRENCY,
        })
    return out


async def dispatch_lead_capi_conversion(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    project: Project,
    lead: dict[str, Any],
    target_stage: Literal["qualified", "won"],
    *,
    event_time: datetime | None = None,
    preserve_higher_stage: bool = False,
    page_id: str | None = None,
    meta_lead_id: str | None = None,
) -> dict[str, Any]:
    """Идемпотентно отправляет событие qualified_lead или purchase в Meta CAPI.

    Гарантирует отсутствие дублей:
    - детерминированный event_id = capi:{project_id}:lead:{lead_id}:{target_stage}
    - повторное переключение статуса на ту же стадию возвращает duplicate и не шлёт повторно
    - проверяет 7-дневное окно атрибуции
    - не откатывает стадию won назад в qualified при preserve_higher_stage=True
    """
    lead_id = int(lead["id"])
    event_id = f"capi:{project.project_id}:lead:{lead_id}:{target_stage}"
    value = float(lead.get("value") or 0.0) if target_stage == "won" else 0.0
    cur = DISPLAY_CURRENCY

    source = str(lead.get("source") or "whatsapp")
    if source not in ("web", "meta_leadgen", "crm", "whatsapp", "instagram"):
        source = "whatsapp"
    ctwa_clid = lead.get("ctwa_clid")
    if source == "crm" and ctwa_clid:
        effective_source = "whatsapp"
    else:
        effective_source = source

    if target_stage == "won":
        event_name = "Purchase"
    elif effective_source in ("whatsapp", "instagram"):
        event_name = project.whatsapp_qualified_event(settings)
    else:
        event_name = "Lead"

    stage_rank = {"lost": 0, "new": 1, "in_progress": 2, "qualified": 3, "won": 4}
    current_stage = str(lead.get("stage") or "new")
    next_stage = (
        current_stage
        if preserve_higher_stage and stage_rank.get(current_stage, 1) > stage_rank.get(target_stage, 1)
        else target_stage
    )

    if not settings.mock_mode and not settings.dry_run and not project.capi_on:
        return {"status": "disabled", "event_id": event_id}

    now_dt = (event_time or datetime.now(timezone.utc)).astimezone(timezone.utc)
    if not is_within_attribution_window(lead.get("attributed_at") or lead.get("created_at"), now_dt):
        err = f"Превышено {ATTRIBUTION_WINDOW_DAYS}-дневное окно атрибуции"
        storage.update_capi_lead_stage(
            lead_id,
            stage=next_stage,
            value=value if target_stage == "won" else None,
            currency=cur,
            capi_status="out_of_window",
            capi_error=err,
        )
        return {"status": "out_of_window", "event_id": event_id, "error": err}

    existing = storage.get_delivery(project.project_id, event_id)
    if existing and is_already_delivered(existing.get("status"), settings):
        storage.update_capi_lead_stage(
            lead_id,
            stage=next_stage,
            value=value if target_stage == "won" else None,
            currency=cur,
            qualified_event_id=event_id if target_stage == "qualified" else None,
            purchase_event_id=event_id if target_stage == "won" else None,
            capi_status=existing["status"],
            clear_error=True,
        )
        return {"status": "duplicate", "event_id": event_id, "delivery_status": existing["status"]}

    # Для CAPI нужен хотя бы один идентификатор пользователя
    phone_hash = lead.get("phone_hash") or hash_phone(lead.get("phone"))
    effective_meta_lead_id = meta_lead_id
    if not effective_meta_lead_id:
        ext_val = str(lead.get("external_id") or "")
        if ext_val.startswith("meta:"):
            effective_meta_lead_id = ext_val.split(":", 1)[1].strip() or None

    ig_sid = ig_sid_from_external_id(lead.get("external_id")) if effective_source == "instagram" else None
    if not phone_hash and not ctwa_clid and not effective_meta_lead_id and not ig_sid:
        err = "Недостаточно данных для Meta CAPI (нужен телефон, ctwa_clid или lead_id)"
        storage.upsert_delivery(
            event_id=event_id,
            project_id=project.project_id,
            event_name=event_name,
            value=value,
            currency=cur,
            status="failed",
            attempts=0,
            last_error=err,
        )
        storage.update_capi_lead_stage(
            lead_id,
            stage=next_stage,
            value=value if target_stage == "won" else None,
            currency=cur,
            qualified_event_id=event_id if target_stage == "qualified" else None,
            purchase_event_id=event_id if target_stage == "won" else None,
            capi_status="failed",
            capi_error=err,
        )
        return {"status": "failed", "event_id": event_id, "error": err}

    # Стадию и сумму пишем до отправки: пока Meta отвечает, продажу могут отменить или исправить
    storage.update_capi_lead_stage(
        lead_id, stage=next_stage, value=value if target_stage == "won" else None, currency=cur
    )
    res = await send_capi_event(
        settings,
        storage,
        http,
        project,
        event_id=event_id,
        event_name=event_name,
        value=value,
        currency=cur,
        source=effective_source,
        event_time_iso=now_dt.isoformat(timespec="seconds"),
        phone_hash=phone_hash,
        ctwa_clid=ctwa_clid if effective_source in ("whatsapp", "instagram") else None,
        page_id=(page_id or project.meta_page_id) if effective_source in ("whatsapp", "instagram") else None,
        lead_id=effective_meta_lead_id if effective_source in ("crm", "meta_leadgen") else None,
        messaging_channel=effective_source if effective_source in ("whatsapp", "instagram") else None,
        ig_sid=ig_sid,
    )
    st = str(res.get("status") or "failed")
    err_msg = res.get("error")
    storage.update_capi_lead_stage(
        lead_id,
        qualified_event_id=event_id if target_stage == "qualified" else None,
        purchase_event_id=event_id if target_stage == "won" else None,
        capi_status=st if st != "duplicate" else "sent",
        capi_error=err_msg,
        clear_error=(err_msg is None),
    )
    return res


def ensure_mock_leads_seeded(settings: Settings, storage: Storage, projects: list[Project]) -> None:
    """В MOCK_MODE один раз заполняет capi_leads и conversion_deliveries реалистичными данными в тенге."""
    if not settings.mock_mode:
        return
    now = datetime.now(timezone.utc)
    for project in projects:
        if storage.list_capi_leads(project_id=project.project_id, limit=1):
            continue
        pid = project.project_id
        samples = [
            # (ext, name, phone, region, ad_suffix, ad_name, stage, crm_mode, value, days_ago, capi_status, err)
            ("seed_1", "Айгерим Нурланова", "+77011234501", "Алматы", "ad_top_1", "Кейс + скидка 20% на первый визит", "won", "crm", 185000, 1, "mock", None),
            ("seed_2", "Данияр Касымов", "+77022345602", "Астана", "ad_top_1", "Кейс + скидка 20% на первый визит", "won", "crm", 240000, 2, "mock", None),
            ("seed_3", "Мадина Серикова", "+77073456703", "Алматы", "ad_top_2", "Видео-отзыв клиента (Reels)", "qualified", "manual", 0, 2, "mock", None),
            ("seed_4", "Ерлан Абдрахманов", "+77774567804", "Шымкент", "ad_top_2", "Видео-отзыв клиента (Reels)", "won", "manual", 120000, 3, "mock", None),
            ("seed_5", "Асель Омарова", "+77055678905", "Караганда", "ad_mid_3", "Сравнение до/после карусель", "qualified", "crm", 0, 4, "failed", "HTTP 400: Invalid OAuth access token"),
            ("seed_6", "Тимур Жумабаев", "+77086789006", "Астана", "ad_top_1", "Кейс + скидка 20% на первый визит", "in_progress", "manual", 0, 1, "not_sent", None),
            ("seed_7", "Динара Бектурова", "+77017890107", "Алматы", "ad_mid_3", "Сравнение до/после карусель", "new", "manual", 0, 0, "not_sent", None),
            ("seed_8", "Руслан Алиев", "+77028901208", "Атырау", "ad_low_4", "Общий баннер без оффера", "lost", "crm", 0, 5, "not_sent", None),
            ("seed_9", "Камила Смагулова", "+77079012309", "Алматы", "ad_top_2", "Видео-отзыв клиента (Reels)", "new", "manual", 0, 9, "out_of_window", "Превышено 7-дневное окно атрибуции"),
        ]
        for ext, name, phone, region, ad_suf, ad_name, stage, crm_mode, val, days_ago, c_status, err in samples:
            created = (now - timedelta(days=days_ago, hours=2)).isoformat(timespec="seconds")
            lead = storage.upsert_capi_lead(
                project_id=pid,
                external_id=f"mock:{pid}:{ext}",
                source="whatsapp",
                crm_mode=crm_mode,
                lead_name=name,
                phone=phone,
                phone_hash=hash_phone(phone),
                region=region,
                ad_id=f"{pid}_{ad_suf}",
                ad_name=ad_name,
                campaign_id=f"{pid}_camp_1",
                campaign_name=f"{project.name} — Основная",
                ctwa_clid=f"ctwa_{pid}_{ext}",
                stage=stage,
                value=float(val),
                currency=DISPLAY_CURRENCY,
                capi_status=c_status,
                capi_error=err,
                created_at=created,
            )
            if stage in ("qualified", "won") and c_status in ("mock", "sent", "failed"):
                q_ev = f"capi:{pid}:lead:{lead['id']}:qualified"
                storage.upsert_delivery(
                    event_id=q_ev,
                    project_id=pid,
                    event_name="Lead",
                    value=0.0,
                    currency=DISPLAY_CURRENCY,
                    status=c_status,
                    attempts=1,
                    last_error=err,
                )
                p_ev = None
                if stage == "won":
                    p_ev = f"capi:{pid}:lead:{lead['id']}:won"
                    storage.upsert_delivery(
                        event_id=p_ev,
                        project_id=pid,
                        event_name="Purchase",
                        value=float(val),
                        currency=DISPLAY_CURRENCY,
                        status=c_status,
                        attempts=1,
                        last_error=err,
                    )
                storage.update_capi_lead_stage(
                    lead["id"],
                    stage=stage,
                    qualified_event_id=q_ev,
                    purchase_event_id=p_ev,
                    capi_status=c_status,
                    capi_error=err,
                )


def _leads_in_range(storage: Storage, project_id: str, since: date, until: date, tz: ZoneInfo) -> list[dict]:
    """Когортные заявки проекта за дни периода (по created_at) — для экрана «Реклама»."""
    return storage.capi_leads_created_between(
        project_id,
        datetime.combine(since, time.min, tzinfo=tz),
        datetime.combine(until + timedelta(days=1), time.min, tzinfo=tz),
    )


def _leads_for_dashboard(storage: Storage, project_id: str, since: date, until: date, tz: ZoneInfo) -> list[dict]:
    """Заявки, созданные ИЛИ оплаченные (closed_at) за дни периода — для дашборда и креативов."""
    return storage.capi_leads_for_analytics(
        project_id,
        datetime.combine(since, time.min, tzinfo=tz),
        datetime.combine(until + timedelta(days=1), time.min, tzinfo=tz),
    )


async def build_dashboard_overview(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    *,
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
) -> dict[str, Any]:
    """Раздел 3.1 ТЗ: общая статистика, 4 этапа воронки, регионы, кабинеты и динамика по дням."""
    since, until = _default_range(settings, date_from, date_to)
    projects = select_projects_for_workspace(settings, project_id, workspace_id)
    ensure_mock_leads_seeded(settings, storage, projects)

    total_spend = 0.0
    total_impressions = 0
    total_clicks = 0
    total_meta_leads = 0
    total_gross_profit = 0.0
    has_margin = False
    daily_map: dict[str, dict[str, Any]] = {}
    region_map: dict[str, dict[str, Any]] = {}
    by_account: list[dict[str, Any]] = []
    all_created_leads: list[dict] = []
    all_won_sales: list[dict] = []
    errors: list[dict[str, str]] = []
    since_iso, until_iso = since.isoformat(), until.isoformat()

    for project in projects:
        proj_rows = _leads_for_dashboard(storage, project.project_id, since, until, settings.tz)
        proj_leads = [
            l for l in proj_rows
            if (cd := _lead_created_date(l, settings.tz)) is not None and since_iso <= cd <= until_iso
        ]
        proj_sales = [
            l for l in proj_rows
            if l.get("stage") == "won"
            and (sd := _sale_date(l, settings.tz)) is not None
            and since_iso <= sd <= until_iso
        ]
        all_created_leads.extend(proj_leads)
        all_won_sales.extend(proj_sales)

        p_spend = 0.0
        p_imp = 0
        p_clk = 0
        p_meta_leads = 0
        meta_regions: set[str] = set()

        try:
            meta = get_meta_client(project, settings, http)
            currency = await meta.account_currency(project.meta_ad_account_id or "")
            rate = (await rate_to_kzt(settings, http, currency, until))["rate"]
            d_rows = await meta.daily_range(
                project.meta_ad_account_id or "", since, until, project.lead_action_types
            )
            for day, row in d_rows.items():
                ds = day.isoformat()
                day_spend = float(row.spend or 0.0) * rate
                p_spend += day_spend
                p_imp += int(row.impressions or 0)
                p_clk += int(row.clicks or 0)
                p_meta_leads += int(row.leads or 0)
                bucket = daily_map.setdefault(
                    ds,
                    {"date": ds, "spend": 0.0, "impressions": 0, "clicks": 0, "leads": 0, "purchases": 0, "revenue": 0.0},
                )
                bucket["spend"] += day_spend
                bucket["impressions"] += int(row.impressions or 0)
                bucket["clicks"] += int(row.clicks or 0)
                bucket["leads"] += int(row.leads or 0)

            reg_rows = await meta.region_breakdown(
                project.meta_ad_account_id or "", since, until, project.lead_action_types
            )
            for rr in reg_rows:
                rname = normalize_region_name(rr.get("region"))
                meta_regions.add(rname)
                rb = region_map.setdefault(
                    rname,
                    {"region": rname, "spend": 0.0, "impressions": 0, "clicks": 0, "leads": 0, "purchases": 0, "revenue": 0.0},
                )
                rb["spend"] += float(rr.get("spend") or 0.0) * rate
                rb["impressions"] += int(rr.get("impressions") or 0)
                rb["clicks"] += int(rr.get("clicks") or 0)
                rb["leads"] += int(rr.get("leads") or 0)
        except Exception as e:
            errors.append({"project_id": project.project_id, "error": f"{type(e).__name__}: {e}"})

        # Для уникальных регионов из capi_leads (которых не было в Meta) учитываем созданные лиды
        for l in proj_leads:
            raw_reg = str(l.get("region") or "").strip()
            if not raw_reg:
                continue
            rname = normalize_region_name(raw_reg)
            if rname not in meta_regions:
                rb = region_map.setdefault(
                    rname,
                    {"region": rname, "spend": 0.0, "impressions": 0, "clicks": 0, "leads": 0, "purchases": 0, "revenue": 0.0},
                )
                rb["leads"] += 1

        # Продажи и выручка по дате оплаты (closed_at) и нормализованным регионам
        p_qualified = sum(1 for l in proj_leads if l.get("stage") in ("qualified", "won"))
        p_purchases = len(proj_sales)
        p_revenue = round(sum(float(l.get("value") or 0.0) for l in proj_sales), 2)
        if project.gross_margin_pct is not None:
            has_margin = True
            total_gross_profit += p_revenue * (project.gross_margin_pct / 100.0)
        else:
            total_gross_profit += p_revenue

        for l in proj_sales:
            ds = _sale_date(l, settings.tz)
            if ds:
                bucket = daily_map.setdefault(
                    ds,
                    {"date": ds, "spend": 0.0, "impressions": 0, "clicks": 0, "leads": 0, "purchases": 0, "revenue": 0.0},
                )
                bucket["purchases"] += 1
                bucket["revenue"] += float(l.get("value") or 0.0)
            raw_reg = str(l.get("region") or "").strip()
            if raw_reg:
                rname = normalize_region_name(raw_reg)
                rb = region_map.setdefault(
                    rname,
                    {"region": rname, "spend": 0.0, "impressions": 0, "clicks": 0, "leads": 0, "purchases": 0, "revenue": 0.0},
                )
                rb["purchases"] += 1
                rb["revenue"] += float(l.get("value") or 0.0)

        p_leads_effective = p_meta_leads or len(proj_leads)
        total_spend += p_spend
        total_impressions += p_imp
        total_clicks += p_clk
        total_meta_leads += p_leads_effective

        p_romi = _safe_roi_pct(p_revenue, p_spend)
        p_roi = _safe_roi_pct_with_margin(p_revenue, p_spend, project.gross_margin_pct)
        by_account.append({
            "project_id": project.project_id,
            "name": project.name,
            "meta_ad_account_id": project.meta_ad_account_id or "—",
            "crm_type": project.crm_type,
            "spend": round(p_spend, 2),
            "impressions": p_imp,
            "clicks": p_clk,
            "leads": p_leads_effective,
            "cpl": _safe_div(p_spend, p_leads_effective),
            "qualified_leads": p_qualified,
            "purchases": p_purchases,
            "revenue": p_revenue,
            "gross_margin_pct": project.gross_margin_pct,
            "roi_pct": p_roi,
            "romi_pct": p_romi,
            "currency": DISPLAY_CURRENCY,
        })

    total_spend = round(total_spend, 2)
    total_qualified = sum(1 for l in all_created_leads if l.get("stage") in ("qualified", "won"))
    total_purchases = len(all_won_sales)
    total_revenue = round(sum(float(l.get("value") or 0.0) for l in all_won_sales), 2)
    romi_pct = _safe_roi_pct(total_revenue, total_spend)
    roi_pct = (
        round(((total_gross_profit - total_spend) / total_spend) * 100, 1)
        if (has_margin and total_spend > 0)
        else romi_pct
    )

    daily = []
    for ds in sorted(daily_map.keys()):
        b = daily_map[ds]
        sp = round(b["spend"], 2)
        rev = round(b["revenue"], 2)
        daily.append({
            **b,
            "spend": sp,
            "revenue": rev,
            "romi_pct": _safe_roi_pct(rev, sp),
        })

    by_region = sorted(
        (
            {
                **r,
                "spend": round(r["spend"], 2),
                "revenue": round(r["revenue"], 2),
                "cpl": _safe_div(r["spend"], r["leads"]),
                "share_pct": round((r["leads"] / sum(x["leads"] for x in region_map.values())) * 100, 1)
                if sum(x["leads"] for x in region_map.values()) > 0
                else 0.0,
            }
            for r in region_map.values()
        ),
        key=lambda x: (-x["leads"], -x["spend"]),
    )

    return {
        "currency": DISPLAY_CURRENCY,
        "currency_symbol": "₸",
        "attribution_window_days": ATTRIBUTION_WINDOW_DAYS,
        "period": {"from": since.isoformat(), "to": until.isoformat()},
        "totals": {
            "spend": total_spend,
            "impressions": total_impressions,
            "clicks": total_clicks,
            "leads": total_meta_leads,
            "cpl": _safe_div(total_spend, total_meta_leads),
            "qualified_leads": total_qualified,
            "cost_per_qualified": _safe_div(total_spend, total_qualified),
            "purchases": total_purchases,
            "revenue": total_revenue,
            "roi_pct": roi_pct,
            "romi_pct": romi_pct,
        },
        "funnel_stages": _build_four_stage_funnel(
            all_created_leads, total_spend, total_meta_leads, won_override=total_purchases
        ),
        "by_region": by_region,
        "by_account": by_account,
        "daily": daily,
        "errors": errors,
    }


async def build_creatives_analytics(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    *,
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
) -> dict[str, Any]:
    """Раздел 3.2 ТЗ: ROI-аналитика по креативам, воронка по каждому объявлению, превью и график по дням."""
    since, until = _default_range(settings, date_from, date_to)
    projects = select_projects_for_workspace(settings, project_id, workspace_id)
    ensure_mock_leads_seeded(settings, storage, projects)

    items: list[dict[str, Any]] = []
    daily_map: dict[str, dict[str, Any]] = {}
    errors: list[dict[str, str]] = []

    since_iso, until_iso = since.isoformat(), until.isoformat()
    now_mono = monotonic_time.monotonic()
    for project in projects:
        proj_rows = _leads_for_dashboard(storage, project.project_id, since, until, settings.tz)
        proj_leads = [
            l for l in proj_rows
            if (cd := _lead_created_date(l, settings.tz)) is not None and since_iso <= cd <= until_iso
        ]
        proj_sales = [
            l for l in proj_rows
            if l.get("stage") == "won"
            and (sd := _sale_date(l, settings.tz)) is not None
            and since_iso <= sd <= until_iso
        ]
        leads_by_ad: dict[str, list[dict]] = {}
        sales_by_ad: dict[str, list[dict]] = {}
        for l in proj_leads:
            aid = str(l.get("ad_id") or "").strip()
            if aid:
                leads_by_ad.setdefault(aid, []).append(l)
        for l in proj_sales:
            aid = str(l.get("ad_id") or "").strip()
            if aid:
                sales_by_ad.setdefault(aid, []).append(l)

        cached_previews = storage.get_cached_creative_previews(project.project_id)

        try:
            meta = get_meta_client(project, settings, http)
            currency = await meta.account_currency(project.meta_ad_account_id or "")
            rate = (await rate_to_kzt(settings, http, currency, until))["rate"]
            d_rows = await meta.daily_range(
                project.meta_ad_account_id or "", since, until, project.lead_action_types
            )
            for day, row in d_rows.items():
                ds = day.isoformat()
                b = daily_map.setdefault(
                    ds,
                    {"date": ds, "spend": 0.0, "leads": 0, "purchases": 0, "revenue": 0.0},
                )
                b["spend"] += float(row.spend or 0.0) * rate
                b["leads"] += int(row.leads or 0)

            for l in proj_sales:
                ds = _sale_date(l, settings.tz)
                if ds:
                    b = daily_map.setdefault(
                        ds,
                        {"date": ds, "spend": 0.0, "leads": 0, "purchases": 0, "revenue": 0.0},
                    )
                    b["purchases"] += 1
                    b["revenue"] += float(l.get("value") or 0.0)

            ad_rows = await meta.ad_insights_with_creatives(
                project.meta_ad_account_id or "", since, until, project.lead_action_types
            )
            for ad in ad_rows:
                ad_id = str(ad.get("ad_id") or "")
                ad_leads = leads_by_ad.get(ad_id, [])
                ad_sales = sales_by_ad.get(ad_id, [])
                raw_preview = str(ad.get("preview_url") or "").strip()
                cache_key = (project.project_id, ad_id)
                if raw_preview:
                    _preview_cache[cache_key] = (now_mono, raw_preview)
                    preview_url = raw_preview
                else:
                    mem = _preview_cache.get(cache_key)
                    if mem and (now_mono - mem[0]) < PREVIEW_CACHE_TTL_SEC:
                        preview_url = mem[1]
                    else:
                        preview_url = cached_previews.get(ad_id, "")

                spend = round(float(ad.get("spend") or 0.0) * rate, 2)
                leads_cnt = int(ad.get("leads") or 0) or len(ad_leads)
                qualified_cnt = sum(1 for l in ad_leads if l.get("stage") in ("qualified", "won"))
                purchases_cnt = len(ad_sales)
                revenue = round(sum(float(l.get("value") or 0.0) for l in ad_sales), 2)
                romi_pct = _safe_roi_pct(revenue, spend)
                roi_pct = _safe_roi_pct_with_margin(revenue, spend, project.gross_margin_pct)
                items.append({
                    "project_id": project.project_id,
                    "project_name": project.name,
                    "ad_id": ad_id,
                    "ad_name": ad.get("ad_name") or ad_id,
                    "campaign_name": ad.get("campaign_name") or "",
                    "offer": ad.get("offer") or "",
                    "audience": ad.get("audience") or "",
                    "copy_text": ad.get("copy_text") or "",
                    "preview_url": preview_url,
                    "spend": spend,
                    "impressions": int(ad.get("impressions") or 0),
                    "clicks": int(ad.get("clicks") or 0),
                    "leads": leads_cnt,
                    "cpl": _safe_div(spend, leads_cnt),
                    "qualified_leads": qualified_cnt,
                    "cost_per_qualified": _safe_div(spend, qualified_cnt),
                    "purchases": purchases_cnt,
                    "revenue": revenue,
                    "roi_pct": roi_pct,
                    "romi_pct": romi_pct,
                    "currency": DISPLAY_CURRENCY,
                    "funnel": _build_four_stage_funnel(
                        ad_leads, spend, leads_cnt, won_override=purchases_cnt
                    ),
                })
        except Exception as e:
            errors.append({"project_id": project.project_id, "error": f"{type(e).__name__}: {e}"})

    items.sort(key=lambda x: (-x["revenue"], -x["qualified_leads"], -x["leads"], -x["spend"]))
    daily = [
        {
            **daily_map[ds],
            "spend": round(daily_map[ds]["spend"], 2),
            "revenue": round(daily_map[ds]["revenue"], 2),
            "romi_pct": _safe_roi_pct(daily_map[ds]["revenue"], daily_map[ds]["spend"]),
        }
        for ds in sorted(daily_map.keys())
    ]

    return {
        "currency": DISPLAY_CURRENCY,
        "currency_symbol": "₸",
        "period": {"from": since.isoformat(), "to": until.isoformat()},
        "items": items,
        "daily": daily,
        "errors": errors,
    }


def list_analytics_leads(
    settings: Settings,
    storage: Storage,
    *,
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    stage: str | None = None,
    capi_status: str | None = None,
    q: str | None = None,
    limit: int = 200,
    offset: int = 0,
) -> dict[str, Any]:
    """Раздел 3.3 ТЗ: единая база заявок (для проектов с CRM и без CRM) с пагинацией."""
    projects = select_projects_for_workspace(settings, project_id, workspace_id)
    ensure_mock_leads_seeded(settings, storage, projects)
    allowed_ids = [p.project_id for p in projects]
    proj_ids_filter = None if project_id else (allowed_ids if workspace_id else None)
    safe_limit = max(1, min(int(limit), 500))
    safe_offset = max(0, int(offset))

    total = storage.count_capi_leads(
        project_id=project_id,
        project_ids=proj_ids_filter,
        date_from=date_from,
        date_to=date_to,
        tz=settings.tz,
        stage=stage,
        capi_status=capi_status,
        q=q,
    )
    rows = storage.list_capi_leads(
        project_id=project_id,
        project_ids=proj_ids_filter,
        date_from=date_from,
        date_to=date_to,
        tz=settings.tz,
        stage=stage,
        capi_status=capi_status,
        q=q,
        limit=safe_limit,
        offset=safe_offset,
    )
    now = datetime.now(timezone.utc)
    proj_names = {p.project_id: p.name for p in projects}
    items = []
    for r in rows:
        items.append({
            **r,
            "project_name": proj_names.get(r["project_id"], r["project_id"]),
            "stage_label": STAGE_LABELS.get(r.get("stage") or "new", r.get("stage") or "new"),
            "within_attribution_window": is_within_attribution_window(r.get("attributed_at") or r.get("created_at"), now),
        })
    return {
        "currency": DISPLAY_CURRENCY,
        "currency_symbol": "₸",
        "attribution_window_days": ATTRIBUTION_WINDOW_DAYS,
        "total": total,
        "offset": safe_offset,
        "limit": safe_limit,
        "has_more": (safe_offset + len(items)) < total,
        "count": len(items),
        "items": items,
    }


def build_capi_monitor(
    settings: Settings,
    storage: Storage,
    *,
    project_id: str | None = None,
    workspace_id: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    status: str | None = None,
    limit: int = 200,
) -> dict[str, Any]:
    """Раздел 3.4 ТЗ: мониторинг отправки событий в Meta CAPI и причины ошибок."""
    projects = select_projects_for_workspace(settings, project_id, workspace_id)
    ensure_mock_leads_seeded(settings, storage, projects)
    allowed_ids = [p.project_id for p in projects]

    filters: dict[str, Any] = {
        "project_id": project_id,
        "project_ids": None if project_id else (allowed_ids if workspace_id else None),
        "date_from": date_from,
        "date_to": date_to,
        "tz": settings.tz,
        "status": status,
    }
    # Список на экране ограничен, а счётчики считаются по всему журналу
    rows = storage.list_deliveries_filtered(**filters, limit=limit)

    total = 0
    qualified_sent = 0
    purchases_sent = 0
    sent_count = 0
    error_count = 0
    mock_count = 0
    dry_run_count = 0
    reasons: Counter[str] = Counter()

    for r in storage.delivery_stats(**filters):
        cnt = int(r.get("cnt") or 0)
        st = r.get("status") or ""
        ev_name = r.get("event_name") or ""
        total += cnt
        if ev_name in ("Lead", "LeadSubmitted", "QualifiedLead"):
            qualified_sent += cnt
        elif ev_name == "Purchase":
            purchases_sent += cnt

        if st == "sent":
            sent_count += cnt
        elif st == "mock":
            mock_count += cnt
        elif st == "dry_run":
            dry_run_count += cnt
        elif st == "failed":
            error_count += cnt
            reason = (r.get("last_error") or "Неизвестная ошибка").strip()
            reasons[reason[:180]] += cnt

    return {
        "currency": DISPLAY_CURRENCY,
        "currency_symbol": "₸",
        "summary": {
            "total": total,
            "qualified_sent": qualified_sent,
            "purchases_sent": purchases_sent,
            "sent_count": sent_count,
            "success_count": sent_count,
            "error_count": error_count,
            "mock_count": mock_count,
            "dry_run_count": dry_run_count,
        },
        "error_reasons": [
            {"reason": reason, "count": cnt} for reason, cnt in reasons.most_common(10)
        ],
        "deliveries": rows,
    }
