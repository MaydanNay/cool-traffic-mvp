"""Клиент Meta Conversions API (CAPI) и задача синхронизации конверсий."""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from app.attribution import find_conversion_lead, match_conversion_to_lead
from app.config import Project, Settings, select_projects
from app.storage import Storage

log = logging.getLogger(__name__)

ACTION_SOURCE_BY_ORIGIN = {
    "web": "website",
    "manual": "website",
    "meta_leadgen": "system_generated",
    "crm": "system_generated",
    "whatsapp": "business_messaging",
    "instagram": "business_messaging",
}


def _parse_event_time(iso_str: str | None) -> int:
    if not iso_str:
        return int(datetime.now(timezone.utc).timestamp())
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp())
    except Exception:
        return int(datetime.now(timezone.utc).timestamp())


def build_capi_payload(
    *,
    event_id: str,
    event_name: str,
    event_time: int,
    source: str,
    currency: str,
    value: float = 0.0,
    phone_hash: str | None = None,
    email_hash: str | None = None,
    fbc: str | None = None,
    fbp: str | None = None,
    ctwa_clid: str | None = None,
    messaging_channel: str | None = None,
    lead_event_source: str | None = None,
    test_event_code: str | None = None,
) -> dict[str, Any]:
    """Собирает и валидирует payload события для Meta Graph API /{pixel_id}/events."""
    if event_name not in ("Lead", "LeadSubmitted", "Purchase"):
        raise ValueError(f"Неподдерживаемый event_name для CAPI: {event_name}")
    if not event_id:
        raise ValueError("event_id обязателен для дедупликации Meta CAPI")

    user_data: dict[str, Any] = {}
    if phone_hash:
        user_data["ph"] = [phone_hash]
    if email_hash:
        user_data["em"] = [email_hash]
    if fbc:
        user_data["fbc"] = fbc
    if fbp:
        user_data["fbp"] = fbp
    if ctwa_clid and ACTION_SOURCE_BY_ORIGIN.get(source, "other") == "business_messaging":
        user_data["ctwa_clid"] = ctwa_clid
    if not user_data:
        raise ValueError("user_data пуст: нужен хотя бы phone_hash, email_hash, fbc, fbp или ctwa_clid")

    action_source = ACTION_SOURCE_BY_ORIGIN.get(source, "other")
    custom_data: dict[str, Any] = {
        "currency": (currency or "KZT").upper(),
        "value": round(float(value or 0.0), 2),
    }
    if action_source == "system_generated":
        custom_data["event_source"] = "crm"
        custom_data["lead_event_source"] = (lead_event_source or "maydi CRM").strip()

    event_obj: dict[str, Any] = {
        "event_name": event_name,
        "event_time": event_time,
        "event_id": event_id,
        "action_source": action_source,
        "user_data": user_data,
        "custom_data": custom_data,
    }
    if action_source == "business_messaging":
        channel = messaging_channel or (source if source in ("whatsapp", "instagram") else None)
        if channel:
            event_obj["messaging_channel"] = channel

    body: dict[str, Any] = {"data": [event_obj]}
    if test_event_code:
        body["test_event_code"] = test_event_code
    return body


async def send_capi_event(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    project: Project,
    *,
    event_id: str,
    event_name: str,
    value: float = 0.0,
    currency: str | None = None,
    source: str = "web",
    event_time_iso: str | None = None,
    phone_hash: str | None = None,
    email_hash: str | None = None,
    fbc: str | None = None,
    fbp: str | None = None,
    ctwa_clid: str | None = None,
    messaging_channel: str | None = None,
    max_attempts: int = 3,
    backoff_base: float = 0.5,
) -> dict[str, Any]:
    """Отправляет одно событие в Meta CAPI с идемпотентностью, ретраями и учётом режимов MOCK/DRY_RUN."""
    existing = storage.get_delivery(project.project_id, event_id)
    if existing and existing.get("status") == "sent":
        return {"event_id": event_id, "status": "duplicate", "attempts": existing.get("attempts", 0)}

    cur = (currency or project.currency or "KZT").upper()
    payload = build_capi_payload(
        event_id=event_id,
        event_name=event_name,
        event_time=_parse_event_time(event_time_iso),
        source=source,
        currency=cur,
        value=value,
        phone_hash=phone_hash,
        email_hash=email_hash,
        fbc=fbc,
        fbp=fbp,
        ctwa_clid=ctwa_clid,
        messaging_channel=messaging_channel,
        test_event_code=project.capi_test_event_code,
    )

    if settings.mock_mode:
        storage.upsert_delivery(
            event_id=event_id,
            project_id=project.project_id,
            event_name=event_name,
            value=value,
            currency=cur,
            status="mock",
            attempts=0,
        )
        return {"event_id": event_id, "status": "mock", "payload": payload}

    if settings.dry_run:
        storage.upsert_delivery(
            event_id=event_id,
            project_id=project.project_id,
            event_name=event_name,
            value=value,
            currency=cur,
            status="dry_run",
            attempts=0,
        )
        return {"event_id": event_id, "status": "dry_run", "payload": payload}

    pixel_id = project.meta_pixel_id
    token = project.capi_token(settings)
    if not pixel_id or not token:
        err = "Не задан meta_pixel_id или capi_access_token/META_ACCESS_TOKEN"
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
        return {"event_id": event_id, "status": "failed", "error": err}

    url = f"https://graph.facebook.com/{settings.meta_api_version}/{pixel_id}/events"
    last_error = ""
    attempts = 0

    for attempt in range(1, max_attempts + 1):
        attempts = attempt
        try:
            resp = await http.post(url, params={"access_token": token}, json=payload, timeout=15)
            if 200 <= resp.status_code < 300:
                storage.upsert_delivery(
                    event_id=event_id,
                    project_id=project.project_id,
                    event_name=event_name,
                    value=value,
                    currency=cur,
                    status="sent",
                    attempts=attempts,
                    last_error=None,
                )
                return {"event_id": event_id, "status": "sent", "attempts": attempts}

            # Ретраим 429 и 5xx
            body_preview = (resp.text or "")[:300]
            last_error = f"HTTP {resp.status_code}: {body_preview}"
            if resp.status_code not in (429,) and resp.status_code < 500:
                break
        except httpx.RequestError as e:
            last_error = f"{type(e).__name__}"

        if attempt < max_attempts:
            await asyncio.sleep(backoff_base * (2 ** (attempt - 1)))

    storage.upsert_delivery(
        event_id=event_id,
        project_id=project.project_id,
        event_name=event_name,
        value=value,
        currency=cur,
        status="failed",
        attempts=attempts,
        last_error=last_error,
    )
    return {"event_id": event_id, "status": "failed", "attempts": attempts, "error": last_error}


async def sync_capi(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    project_id: str | None = None,
) -> dict[str, Any]:
    """Синхронизирует неотправленные события атрибуции/конверсий с Meta CAPI."""
    results, errors, skipped = {}, {}, {}
    real_send = not settings.mock_mode and not settings.dry_run
    oldest = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat(timespec="seconds")

    for project in select_projects(settings, project_id):
        if not project.capi_on:
            skipped[project.project_id] = "feature disabled"
            continue

        events = storage.list_attribution_events(project.project_id)
        deliveries = {d["event_id"]: d for d in storage.list_deliveries(project.project_id)}
        sent_list, dry_list, mock_list, dup_list, failed_list = [], [], [], [], []

        for ev in events:
            ev_id = ev["event_id"]
            existing = deliveries.get(ev_id)
            if existing and existing.get("status") == "sent":
                dup_list.append(ev_id)
                continue

            raw: dict[str, Any] = {}
            try:
                raw = json.loads(ev.get("raw_payload_json") or "{}")
            except Exception:
                raw = {}

            # Сообщения из мессенджеров нужны только для атрибуции. Лид в Meta уходит один раз на клиента,
            # когда он стал квалифицированным: иначе каждое сообщение считалось бы новым лидом.
            # Исключение — заявки с квиза (web) в режиме «отправлять все»: это настройка самого квиза.
            is_quiz_lead = raw.get("event_type") == "lead_captured" and ev.get("source") == "web"
            if raw.get("event_type") in ("inbound_message", "lead_captured") and not is_quiz_lead:
                continue
            # События старше 7 дней Meta не принимает, повторять их бессмысленно
            if real_send and (ev.get("created_at") or "") < oldest:
                continue

            is_crm = ev.get("source") == "crm"
            raw_event_type = raw.get("event_type")
            if raw.get("event_name"):
                event_name = raw["event_name"]
            elif raw_event_type == "purchase" or is_crm:
                event_name = "Purchase"
            else:
                event_name = "Lead"
            value = float(raw.get("value") or 0.0)
            currency = raw.get("currency") or project.currency

            # Продажу и квал. лид из CRM сервис отправляет сразу, под номером заявки. Здесь только повторяем
            # неудачные под тем же номером: с другим Meta посчитала бы вторую покупку.
            send_id = ev_id
            lead = find_conversion_lead(storage, ev, raw)
            if is_quiz_lead:
                lead = storage.find_capi_lead_by_external(project.project_id, ev.get("external_id") or "")
            if lead:
                stage = "won" if event_name == "Purchase" else "qualified"
                if stage == "won" and lead["stage"] != "won":
                    continue  # продажу отменили
                if lead.get("capi_status") == "out_of_window":
                    continue
                send_id = f"capi:{project.project_id}:lead:{lead['id']}:{stage}"
                if (deliveries.get(send_id) or {}).get("status") == "sent":
                    dup_list.append(ev_id)
                    continue
                if stage == "won":
                    value, currency = float(lead.get("value") or 0.0), "KZT"

            # Для CRM-оплаты обогащаем fbc/fbp/email_hash/ctwa_clid из сматченного лида
            fbc, fbp = ev.get("fbc"), ev.get("fbp")
            phone_hash, email_hash = ev.get("phone_hash"), ev.get("email_hash")
            ctwa_clid = raw.get("ctwa_clid")
            messaging_channel = raw.get("messaging_channel")
            if is_crm:
                matched = match_conversion_to_lead(
                    storage,
                    project.project_id,
                    external_id=raw.get("lead_id") or ev.get("external_id"),
                    phone=raw.get("phone"),
                )
                if matched:
                    fbc = fbc or matched.get("fbc")
                    fbp = fbp or matched.get("fbp")
                    phone_hash = phone_hash or matched.get("phone_hash")
                    email_hash = email_hash or matched.get("email_hash")
                    try:
                        matched_raw = json.loads(matched.get("raw_payload_json") or "{}")
                    except Exception:
                        matched_raw = {}
                    ctwa_clid = ctwa_clid or matched_raw.get("ctwa_clid")
                    messaging_channel = messaging_channel or matched_raw.get("messaging_channel")

            try:
                res = await send_capi_event(
                    settings,
                    storage,
                    http,
                    project,
                    event_id=send_id,
                    event_name=event_name,
                    value=value,
                    currency=currency,
                    source=ev.get("source") or "web",
                    event_time_iso=ev.get("created_at"),
                    phone_hash=phone_hash,
                    email_hash=email_hash,
                    fbc=fbc,
                    fbp=fbp,
                    ctwa_clid=ctwa_clid,
                    messaging_channel=messaging_channel,
                )
                st = res["status"]
                if lead and st == "sent":
                    storage.update_capi_lead_stage(
                        lead["id"], capi_status="sent", clear_error=True
                    )
                if st == "sent":
                    sent_list.append(ev_id)
                elif st == "dry_run":
                    dry_list.append(ev_id)
                elif st == "mock":
                    mock_list.append(ev_id)
                elif st == "duplicate":
                    dup_list.append(ev_id)
                else:
                    failed_list.append({"event_id": ev_id, "error": res.get("error")})
            except Exception as e:
                errors[f"{project.project_id}:{ev_id}"] = f"{type(e).__name__}: {e}"

        results[project.project_id] = {
            "sent": sent_list,
            "dry_run": dry_list,
            "mock": mock_list,
            "duplicate": dup_list,
            "failed": failed_list,
        }
        if failed_list:
            errors[project.project_id] = f"{len(failed_list)} событий не доставлены в CAPI"

    return {"projects": results, "errors": errors, "skipped": skipped}
