"""Слой сквозной аналитики: нормализация и хэширование PII, атрибуция и матчинг оплат, расчёт ROMI."""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from app.storage import Storage

AttributionSource = Literal["web", "meta_leadgen", "crm", "whatsapp", "instagram"]
DEFAULT_MATCH_WINDOW_DAYS = 7


def normalize_phone_for_meta(phone: str | None) -> str:
    """Нормализует телефон в цифры (без '+'), приводя 8XXXXXXXXXX к 7XXXXXXXXXX."""
    digits = re.sub(r"\D", "", phone or "")
    if not digits:
        return ""
    if len(digits) == 11 and digits.startswith("8"):
        digits = "7" + digits[1:]
    return digits


def normalize_email_for_meta(email: str | None) -> str:
    """Нормализует email по требованиям Meta CAPI (trim + lower)."""
    return (email or "").strip().lower()


def sha256_hash(value: str | None) -> str | None:
    """Возвращает SHA-256 hex-дайджест в нижнем регистре или None для пустой строки."""
    if not value:
        return None
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def hash_phone(phone: str | None) -> str | None:
    return sha256_hash(normalize_phone_for_meta(phone))


def hash_email(email: str | None) -> str | None:
    return sha256_hash(normalize_email_for_meta(email))


@dataclass
class AttributionInput:
    """Унифицированный адаптер входящего события (web, meta_leadgen, crm, whatsapp, instagram)."""

    event_id: str
    project_id: str
    source: AttributionSource
    external_id: str | None = None
    ad_id: str | None = None
    campaign_id: str | None = None
    fbclid: str | None = None
    fbc: str | None = None
    fbp: str | None = None
    phone: str | None = None
    email: str | None = None
    spend: float = 0.0
    value: float = 0.0
    currency: str = "KZT"
    event_name: Literal["Lead", "Purchase"] = "Lead"
    created_at: datetime | None = None
    raw_payload: dict[str, Any] | None = None


def build_fbc(fbclid: str | None, event_time: datetime | None = None) -> str | None:
    """Формирует параметр fbc формата fb.1.<timestamp_ms>.<fbclid>, если fbc не передан явно."""
    if not fbclid:
        return None
    ts_ms = int((event_time or datetime.now(timezone.utc)).timestamp() * 1000)
    return f"fb.1.{ts_ms}.{fbclid.strip()}"


def ingest_attribution_event(storage: Storage, item: AttributionInput) -> bool:
    """Записывает событие атрибуции в SQLite. Возвращает False, если event_id уже существует."""
    dt = item.created_at or datetime.now(timezone.utc)
    iso_dt = dt.astimezone(timezone.utc).isoformat(timespec="seconds")
    fbc = item.fbc or build_fbc(item.fbclid, dt)
    return storage.record_attribution_event(
        event_id=item.event_id,
        project_id=item.project_id,
        source=item.source,
        external_id=item.external_id,
        ad_id=item.ad_id,
        campaign_id=item.campaign_id,
        fbclid=item.fbclid,
        fbc=fbc,
        fbp=item.fbp,
        phone_hash=hash_phone(item.phone),
        email_hash=hash_email(item.email),
        spend=item.spend,
        raw_payload=item.raw_payload or {},
        created_at=iso_dt,
    )


def match_conversion_to_lead(
    storage: Storage,
    project_id: str,
    *,
    external_id: str | None = None,
    phone: str | None = None,
    deal_time: datetime | None = None,
    window_days: int = DEFAULT_MATCH_WINDOW_DAYS,
) -> dict | None:
    """Ищет исходный лид для оплаты: сначала по external_id/lead_id, затем по phone_hash в окне времени."""
    if external_id:
        found = storage.find_attribution_by_external_id(project_id, external_id)
        if found and found.get("source") != "crm":
            return found

    p_hash = hash_phone(phone)
    if p_hash:
        until_dt = (deal_time or datetime.now(timezone.utc)).astimezone(timezone.utc)
        since_dt = until_dt - timedelta(days=window_days)
        return storage.find_attribution_by_phone_hash(
            project_id,
            p_hash,
            since_dt.isoformat(timespec="seconds"),
            until_dt.isoformat(timespec="seconds"),
        )
    return None


def find_conversion_lead(storage: Storage, event: dict, raw: dict[str, Any]) -> dict | None:
    """Заявка, к которой относится событие qualified_lead / purchase из CRM. Для остальных событий None."""
    if raw.get("event_type") not in ("qualified_lead", "purchase"):
        return None
    lead = storage.find_capi_lead_by_external(event["project_id"], event.get("external_id") or "")
    if not lead and event.get("phone_hash"):
        lead = storage.find_capi_lead_by_phone_hash(event["project_id"], event["phone_hash"])
    return lead


def _safe_romi_pct(revenue: float, spend: float) -> float:
    if spend <= 0:
        return 0.0
    return round(((revenue - spend) / spend) * 100, 2)


def _safe_roas(revenue: float, spend: float) -> float:
    if spend <= 0:
        return 0.0
    return round(revenue / spend, 2)


def _aggregate_bucket(rows: list[dict], key_fn) -> list[dict[str, Any]]:
    buckets: dict[str, dict[str, Any]] = {}
    for r in rows:
        k = key_fn(r) or "unknown"
        if k not in buckets:
            buckets[k] = {"key": k, "spend": 0.0, "leads": 0, "purchases": 0, "revenue": 0.0}
        b = buckets[k]
        b["spend"] += float(r.get("spend") or 0.0)
        b["leads"] += int(r.get("leads") or 0)
        b["purchases"] += int(r.get("purchases") or 0)
        b["revenue"] += float(r.get("revenue") or 0.0)

    result = []
    for b in buckets.values():
        b["spend"] = round(b["spend"], 2)
        b["revenue"] = round(b["revenue"], 2)
        b["roas"] = _safe_roas(b["revenue"], b["spend"])
        b["romi_pct"] = _safe_romi_pct(b["revenue"], b["spend"])
        result.append(b)
    return sorted(result, key=lambda x: (-x["revenue"], -x["leads"], x["key"]))


def _raw(event: dict) -> dict[str, Any]:
    try:
        return json.loads(event.get("raw_payload_json") or "{}")
    except ValueError:
        return {}


def build_attribution_summary(storage: Storage, project_id: str | None = None) -> dict[str, Any]:
    """Строит сводку сквозной аналитики и ROMI по источникам, кампаниям и объявлениям."""
    events = storage.list_attribution_events(project_id)
    deliveries = storage.list_deliveries(project_id)

    # Матчим оплаты (Purchase) к исходным событиям атрибуции
    events_by_id = {e["event_id"]: e for e in events}
    purchases_by_lead: dict[str, tuple[int, float]] = {}

    # Продажи из CRM берём из самих заявок: так отменённые не считаются, а исправленные идут с новой суммой
    crm_events: set[str] = set()
    counted_leads: set[int] = set()
    for e in events:
        lead = find_conversion_lead(storage, e, _raw(e))
        if not lead:
            continue
        crm_events.add(e["event_id"])
        if lead["stage"] != "won" or lead["id"] in counted_leads:
            continue
        counted_leads.add(lead["id"])
        source = storage.find_attribution_by_external_id(e["project_id"], lead["external_id"])
        key_id = (source if source and source.get("ad_id") else e)["event_id"]
        cnt, rev = purchases_by_lead.get(key_id, (0, 0.0))
        purchases_by_lead[key_id] = (cnt + 1, rev + float(lead.get("value") or 0.0))

    for d in deliveries:
        if d["event_id"] in crm_events:
            continue
        if d.get("event_name") != "Purchase" or d.get("status") == "duplicate":
            continue
        ev = events_by_id.get(d["event_id"])
        target_ev = ev
        if ev and ev.get("source") == "crm":
            # Пробуем привязать CRM-покупку к исходному лиду
            raw = {}
            try:
                raw = json.loads(ev.get("raw_payload_json") or "{}")
            except Exception:
                raw = {}
            matched = match_conversion_to_lead(
                storage,
                ev["project_id"],
                external_id=raw.get("lead_id") or ev.get("external_id"),
                phone=raw.get("phone"),
            )
            if matched:
                target_ev = matched
        key_id = target_ev["event_id"] if target_ev else d["event_id"]
        cnt, rev = purchases_by_lead.get(key_id, (0, 0.0))
        purchases_by_lead[key_id] = (cnt + 1, rev + float(d.get("value") or 0.0))

    # Один клиент — один лид, сколько бы он ни написал. Относим его к первому событию с рекламой
    lead_events: dict[tuple, dict] = {}
    for e in events:
        if e.get("source") == "crm":
            continue
        key = (e["project_id"], e.get("external_id") or e["event_id"])
        if key not in lead_events or (e.get("ad_id") and not lead_events[key].get("ad_id")):
            lead_events[key] = e
    lead_event_ids = {e["event_id"] for e in lead_events.values()}

    enriched: list[dict] = []
    for e in events:
        p_cnt, p_rev = purchases_by_lead.get(e["event_id"], (0, 0.0))
        is_crm = e.get("source") == "crm"
        if is_crm and p_cnt == 0:
            continue
        enriched.append({
            "source": e.get("source") or "unknown",
            "campaign_id": e.get("campaign_id") or "unknown",
            "ad_id": e.get("ad_id") or "unknown",
            "spend": float(e.get("spend") or 0.0),
            "leads": 1 if e["event_id"] in lead_event_ids else 0,
            "purchases": p_cnt,
            "revenue": p_rev,
        })

    total_spend = round(sum(x["spend"] for x in enriched), 2)
    total_leads = sum(x["leads"] for x in enriched)
    total_purchases = sum(x["purchases"] for x in enriched)
    total_revenue = round(sum(x["revenue"] for x in enriched), 2)

    return {
        "project_id": project_id,
        "totals": {
            "spend": total_spend,
            "leads": total_leads,
            "purchases": total_purchases,
            "revenue": total_revenue,
            "roas": _safe_roas(total_revenue, total_spend),
            "romi_pct": _safe_romi_pct(total_revenue, total_spend),
        },
        "by_source": _aggregate_bucket(enriched, lambda r: r["source"]),
        "by_campaign": _aggregate_bucket(enriched, lambda r: r["campaign_id"]),
        "by_ad": _aggregate_bucket(enriched, lambda r: r["ad_id"]),
    }
