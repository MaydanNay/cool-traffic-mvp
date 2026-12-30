"""Клиент Meta Conversions API (CAPI) и задача синхронизации конверсий."""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from app.attribution import find_conversion_lead, match_conversion_to_lead
from app.config import Project, Settings, select_projects_for_workspace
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


def ig_sid_from_external_id(external_id: str | None) -> str | None:
    """ID пользователя в директе Instagram (IGSID) из номера заявки «instagram:<id>».
    Через Wazzup вместо него приходит имя пользователя: для Meta оно не годится."""
    channel, _, user_id = str(external_id or "").partition(":")
    if channel == "instagram" and user_id.isdigit() and len(user_id) >= 14:
        return user_id
    return None


def is_already_delivered(status: str | None, settings: Settings) -> bool:
    """Считает событие уже доставленным только для текущего режима работы.

    Тестовые записи mock/dry_run НЕ блокируют реальную отправку после перехода в боевой режим.
    """
    if status == "sent":
        return True
    if settings.mock_mode and status == "mock":
        return True
    if settings.dry_run and status == "dry_run":
        return True
    return False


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
    page_id: str | None = None,
    lead_id: str | None = None,
    messaging_channel: str | None = None,
    lead_event_source: str | None = None,
    test_event_code: str | None = None,
    waba_id: str | None = None,
    ig_sid: str | None = None,
    ig_account_id: str | None = None,
) -> dict[str, Any]:
    """Собирает и валидирует payload события для Meta Graph API /{dataset_or_pixel_id}/events."""
    if event_name not in ("Lead", "LeadSubmitted", "QualifiedLead", "Purchase"):
        raise ValueError(f"Неподдерживаемый event_name для CAPI: {event_name}")
    if not event_id:
        raise ValueError("event_id обязателен для дедупликации Meta CAPI")

    action_source = ACTION_SOURCE_BY_ORIGIN.get(source, "other")
    # В переписке Meta не знает события «Lead»
    if action_source == "business_messaging" and event_name == "Lead":
        event_name = "LeadSubmitted"
    user_data: dict[str, Any] = {}
    if phone_hash:
        user_data["ph"] = [phone_hash]
    if email_hash:
        user_data["em"] = [email_hash]
    if fbc:
        user_data["fbc"] = fbc
    if fbp:
        user_data["fbp"] = fbp
    if ctwa_clid and action_source == "business_messaging":
        user_data["ctwa_clid"] = ctwa_clid
    if lead_id and action_source == "system_generated":
        user_data["lead_id"] = str(lead_id).strip()
    if ig_sid and source == "instagram":
        user_data["ig_sid"] = str(ig_sid).strip()
    if not user_data:
        raise ValueError(
            "user_data пуст: нужен хотя бы phone_hash, email_hash, fbc, fbp, ctwa_clid, ig_sid или lead_id"
        )
    if action_source == "business_messaging":
        # WhatsApp опознаётся по ID аккаунта WhatsApp Business, а не по странице
        if waba_id and source == "whatsapp":
            user_data["whatsapp_business_account_id"] = str(waba_id).strip()
        elif source == "instagram" and ig_account_id:
            user_data["instagram_business_account_id"] = str(ig_account_id).strip()
        elif page_id and source != "whatsapp":
            user_data["page_id"] = str(page_id).strip()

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
    page_id: str | None = None,
    lead_id: str | None = None,
    messaging_channel: str | None = None,
    ig_sid: str | None = None,
    max_attempts: int = 3,
    backoff_base: float = 0.5,
) -> dict[str, Any]:
    """Отправляет одно событие в Meta CAPI с идемпотентностью, ретраями и учётом режимов MOCK/DRY_RUN."""
    existing = storage.get_delivery(project.project_id, event_id)
    if existing and is_already_delivered(existing.get("status"), settings):
        return {"event_id": event_id, "status": "duplicate", "attempts": existing.get("attempts", 0)}

    cur = (currency or project.currency or "KZT").upper()
    # Событие переписки Meta принимает только с меткой самой переписки. Если её нет (заявка добавлена
    # вручную, пришла из Wazzup или другого канала), отправляем как событие CRM по телефону или почте.
    no_chat_id = (source == "whatsapp" and not ctwa_clid) or (source == "instagram" and not ig_sid)
    if no_chat_id and (phone_hash or email_hash or lead_id):
        source, messaging_channel = "crm", None
        if event_name in ("LeadSubmitted", "QualifiedLead"):
            event_name = "Lead"
    action_source = ACTION_SOURCE_BY_ORIGIN.get(source, "other")
    if action_source == "business_messaging" and event_name == "Lead":
        event_name = "LeadSubmitted"  # в журнале то же название, что уходит в Meta
    effective_page_id = (page_id or project.meta_page_id) if action_source == "business_messaging" else None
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
        page_id=effective_page_id,
        lead_id=lead_id,
        messaging_channel=messaging_channel,
        test_event_code=project.capi_test_event_code,
        waba_id=project.meta_waba_id,
        ig_sid=ig_sid,
        ig_account_id=project.meta_ig_account_id,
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

    target_id = (source == "instagram" and project.meta_ig_dataset_id) or project.capi_target_id
    token = project.capi_token(settings)
    err = ""
    if not target_id or not token:
        err = "Не задан meta_dataset_id/meta_pixel_id или capi_access_token/META_ACCESS_TOKEN"
    elif source == "whatsapp" and not project.meta_waba_id:
        err = "Не задан meta_waba_id (ID аккаунта WhatsApp Business): без него Meta не примет событие"
    elif source == "instagram" and not project.meta_ig_account_id:
        err = "Не задан meta_ig_account_id (ID бизнес-аккаунта Instagram): без него Meta не примет событие"
    elif source == "instagram" and not ig_sid:
        err = "Нет ID пользователя Instagram (переписка не из директа Meta): Meta не примет событие"
    if err:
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

    url = f"https://graph.facebook.com/{settings.meta_api_version}/{target_id}/events"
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


REQUIRED_WA_CAPI_SCOPE = "whatsapp_business_manage_events"


async def check_capi_permissions(
    settings: Settings,
    http: httpx.AsyncClient,
    project: Project,
) -> dict[str, Any]:
    """Проверяет наличие права whatsapp_business_manage_events у токена Meta CAPI (без утечки токена)."""
    base = {
        "project_id": project.project_id,
        "required_scope": REQUIRED_WA_CAPI_SCOPE,
        "dataset_id_set": bool(project.meta_dataset_id),
        "pixel_id_set": bool(project.meta_pixel_id),
        "page_id_set": bool(project.meta_page_id),
        "waba_id_set": bool(project.meta_waba_id),
        "ig_account_id_set": bool(project.meta_ig_account_id),
    }
    if settings.mock_mode or settings.dry_run:
        return {
            **base,
            "checked": False,
            "mode": "mock" if settings.mock_mode else "dry_run",
            "has_required_scope": None,
        }

    token = project.capi_token(settings)
    if not token:
        return {
            **base,
            "checked": False,
            "has_required_scope": False,
            "error": "Токен Meta CAPI не задан",
        }

    url = f"https://graph.facebook.com/{settings.meta_api_version}/me/permissions"
    try:
        resp = await http.get(url, params={"access_token": token}, timeout=10)
        if resp.status_code != 200:
            return {
                **base,
                "checked": False,
                "has_required_scope": None,
                "error": f"HTTP {resp.status_code}",
            }
        data = resp.json().get("data") or []
        granted = sorted(
            str(item.get("permission"))
            for item in data
            if isinstance(item, dict) and item.get("status") == "granted" and item.get("permission")
        )
        return {
            **base,
            "checked": True,
            "has_required_scope": REQUIRED_WA_CAPI_SCOPE in granted,
            "granted_scopes_count": len(granted),
        }
    except Exception as e:
        return {
            **base,
            "checked": False,
            "has_required_scope": None,
            "error": type(e).__name__,
        }


async def sync_capi(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    project_id: str | None = None,
    workspace_id: str | None = None,
) -> dict[str, Any]:
    """Синхронизирует неотправленные события атрибуции/конверсий с Meta CAPI."""
    results, errors, skipped = {}, {}, {}
    real_send = not settings.mock_mode and not settings.dry_run
    oldest = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat(timespec="seconds")

    for project in select_projects_for_workspace(settings, project_id, workspace_id):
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
            lead = find_conversion_lead(storage, ev, raw)
            if is_quiz_lead:
                lead = storage.find_capi_lead_by_external(project.project_id, ev.get("external_id") or "")

            ctwa_clid = raw.get("ctwa_clid") or (lead.get("ctwa_clid") if lead else None)
            # Обогащаем fbc/fbp/email_hash/ctwa_clid/page_id из сматченного лида ДО расчёта effective_source и event_name
            fbc, fbp = ev.get("fbc"), ev.get("fbp")
            phone_hash, email_hash = ev.get("phone_hash"), ev.get("email_hash")
            page_id = raw.get("page_id")
            meta_lead_id = raw.get("meta_lead_id")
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
                    page_id = page_id or matched_raw.get("page_id")
                    meta_lead_id = meta_lead_id or matched_raw.get("meta_lead_id")
                    messaging_channel = messaging_channel or matched_raw.get("messaging_channel")

            effective_source = str(ev.get("source") or "web")
            if effective_source == "crm" and ctwa_clid:
                effective_source = "whatsapp"

            if raw.get("event_name"):
                event_name = raw["event_name"]
                if (
                    raw_event_type == "qualified_lead"
                    and effective_source in ("whatsapp", "instagram")
                    and event_name == "Lead"
                ):
                    event_name = project.whatsapp_qualified_event(settings)
            elif raw_event_type == "purchase":
                event_name = "Purchase"
            elif raw_event_type == "qualified_lead":
                if effective_source in ("whatsapp", "instagram"):
                    event_name = project.whatsapp_qualified_event(settings)
                else:
                    event_name = "Lead"
            elif is_crm:
                event_name = "Purchase"
            else:
                event_name = "Lead"
            value = float(raw.get("value") or 0.0)
            currency = raw.get("currency") or project.currency

            # Продажу и квал. лид из CRM сервис отправляет сразу, под номером заявки. Здесь только повторяем
            # неудачные под тем же номером: с другим Meta посчитала бы вторую покупку.
            send_id = ev_id
            if lead:
                stage = "won" if event_name == "Purchase" else "qualified"
                if stage == "won" and lead["stage"] != "won":
                    continue  # продажу отменили
                if lead.get("capi_status") == "out_of_window":
                    continue
                send_id = f"capi:{project.project_id}:lead:{lead['id']}:{stage}"
                if is_already_delivered((deliveries.get(send_id) or {}).get("status"), settings):
                    dup_list.append(ev_id)
                    continue
                if stage == "won":
                    value, currency = float(lead.get("value") or 0.0), "KZT"

            if effective_source == "whatsapp" or (ev.get("source") == "crm" and ctwa_clid):
                effective_source = "whatsapp"
                messaging_channel = messaging_channel or "whatsapp"
            if effective_source == "meta_leadgen" and not meta_lead_id:
                ext_val = str(ev.get("external_id") or "")
                if ext_val.startswith("meta:"):
                    meta_lead_id = ext_val.split(":", 1)[1].strip() or None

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
                    source=effective_source,
                    event_time_iso=ev.get("created_at"),
                    phone_hash=phone_hash,
                    email_hash=email_hash,
                    fbc=fbc,
                    fbp=fbp,
                    ctwa_clid=ctwa_clid,
                    page_id=page_id or project.meta_page_id,
                    lead_id=meta_lead_id,
                    messaging_channel=messaging_channel,
                    ig_sid=ig_sid_from_external_id(lead["external_id"] if lead else ev.get("external_id")),
                )
                st = res["status"]
                if is_already_delivered(st, settings):
                    deliveries[send_id] = {"event_id": send_id, "status": st}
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
