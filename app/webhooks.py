"""Приём лидов (замена Albato / ApiX-Drive): сайты, Tilda, квизы и Meta Lead Ads →
лист «Лиды» в Google Sheets + карточка лида в Telegram.

Порядок обработки одного лида:
1. external_id резервируется в state.db (processed_leads, UNIQUE) — если уже есть, это дубль:
   ответ {"status": "duplicate"}, без записи в таблицу и без сообщения;
2. строка дописывается в лист «Лиды» (RAW, под блокировкой проекта);
   если запись не удалась — резерв снимается и отдаётся 500, чтобы отправитель повторил доставку;
3. карточка лида уходит в Telegram (сбой Telegram лид не теряет — он уже в таблице).

Лист РНП модуль не читает и не пишет.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
from collections import defaultdict
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Literal
from urllib.parse import parse_qsl

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel

from app.attribution import AttributionInput, hash_phone, ingest_attribution_event
from app.capi_dashboard import DISPLAY_CURRENCY, dispatch_lead_capi_conversion
from app.collectors.meta import MetaClient
from app.config import Project, Settings, load_projects, select_projects
from app.notifier import send_message
from app.sheets import append_lead_row, open_sheet

log = logging.getLogger(__name__)

router = APIRouter(prefix="/webhooks", tags=["webhooks"])

MAX_BODY_BYTES = 64 * 1024
FIELD_LIMIT = 300
COMMENT_LIMIT = 3000

# Поля входящей заявки → наши поля (ключи сравниваются без учёта регистра)
ALIASES: dict[str, tuple[str, ...]] = {
    "external_id": ("external_id", "tranid", "lead_id", "request_id"),
    "name": ("name", "имя", "fio", "фио", "full_name", "client_name", "first_name"),
    "phone": ("phone", "телефон", "tel", "phone_number", "mobile"),
    "source": ("source", "источник", "formname", "form_name"),
    "utm_source": ("utm_source",),
    "utm_medium": ("utm_medium",),
    "utm_campaign": ("utm_campaign",),
    "utm_content": ("utm_content",),
    "utm_term": ("utm_term",),
    "fbclid": ("fbclid",),
    "region": ("region", "city", "город", "регион"),
    "ad_id": ("ad_id",),
    "campaign_id": ("campaign_id",),
    "comment": ("comment", "комментарий", "message", "сообщение", "text"),
}
# Служебные поля, которые не нужно переносить в комментарий
TECH_KEYS = {"secret", "test", "formid", "cookies", "api_key", "apikey"}


@dataclass
class Lead:
    external_id: str
    created_at: datetime
    name: str = ""
    phone: str = ""
    source: str = ""
    utm_source: str = ""
    utm_medium: str = ""
    utm_campaign: str = ""
    utm_content: str = ""
    utm_term: str = ""
    fbclid: str = ""
    comment: str = ""
    region: str = ""
    ad_id: str = ""
    campaign_id: str = ""

    def to_row(self, settings: Settings) -> dict[str, Any]:
        row = {
            "external_id": self.external_id,
            "created_at": self.created_at.astimezone(settings.tz).strftime("%Y-%m-%d %H:%M:%S"),
            "name": self.name,
            "phone": self.phone,
            "source": self.source,
            "utm_source": self.utm_source,
            "utm_medium": self.utm_medium,
            "utm_campaign": self.utm_campaign,
            "utm_content": self.utm_content,
            "utm_term": self.utm_term,
            "fbclid": self.fbclid,
            "comment": self.comment,
        }
        return row


# ------------------------------------------------------------------ helpers

def _rt(request: Request):
    return request.app.state.runtime


def _project(settings: Settings, project_id: str) -> Project:
    try:
        return select_projects(settings, project_id)[0]
    except KeyError:
        raise HTTPException(status_code=404, detail="Проект не найден или выключен")


def _clip(value: Any, limit: int = FIELD_LIMIT) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        value = json.dumps(value, ensure_ascii=False)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(value)).strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def normalize_phone(raw: str) -> tuple[str, str]:
    """('+7 (999) 123-45-67') → ('+79991234567', '79991234567'). Возвращает (для показа, цифры)."""
    digits = re.sub(r"\D", "", raw or "")
    if not digits:
        return _clip(raw), ""
    return ("+" + digits if raw.strip().startswith("+") else digits), digits


def _dedupe_digits(digits: str) -> str:
    """Ключ дубля по телефону: «8 999 …» и «+7 999 …» — один и тот же номер (РФ/КЗ)."""
    if len(digits) == 11 and digits.startswith("8"):
        return "7" + digits[1:]
    return digits


async def _read_body(request: Request) -> bytes:
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Слишком большой запрос")
    body = await request.body()
    if len(body) > MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Слишком большой запрос")
    return body


def _parse_payload(body: bytes, content_type: str) -> dict[str, Any]:
    """JSON (квизы, свой сайт) или application/x-www-form-urlencoded (Tilda и большинство конструкторов)."""
    if "multipart/form-data" in content_type:
        raise HTTPException(status_code=415, detail="multipart не поддерживается: шлите JSON или urlencoded")
    text = body.decode("utf-8", errors="replace").strip()
    if "json" in content_type or text.startswith("{"):
        try:
            data = json.loads(text or "{}")
        except ValueError:
            raise HTTPException(status_code=422, detail="Некорректный JSON")
    else:
        data = dict(parse_qsl(text, keep_blank_values=True))
    if not isinstance(data, dict):
        raise HTTPException(status_code=422, detail="Ожидается JSON-объект")
    return data


def _check_secret(project: Project, request: Request, payload: dict[str, Any]) -> None:
    if not project.webhook_secret:
        return
    provided = (
        request.headers.get("x-webhook-secret")
        or request.query_params.get("secret")
        or str(payload.get("secret") or "")
    )
    if not hmac.compare_digest(provided.encode(), project.webhook_secret.encode()):
        raise HTTPException(status_code=403, detail="Неверный webhook secret")


def build_site_lead(payload: dict[str, Any], settings: Settings, now: datetime | None = None) -> Lead:
    now = now or datetime.now(timezone.utc)
    lower = {str(k).strip().lower(): v for k, v in payload.items()}
    used: set[str] = set()

    def pick(field: str) -> str:
        for alias in ALIASES[field]:
            if alias in lower and _clip(lower[alias]):
                used.add(alias)
                return _clip(lower[alias])
        return ""

    values = {f: pick(f) for f in ALIASES}
    phone, digits = normalize_phone(values["phone"])
    if not values["name"] and not digits:
        raise HTTPException(status_code=422, detail="Нужен хотя бы phone или name")

    # Остальные поля формы/квиза (ответы на вопросы, email и т.п.) — в комментарий
    extras = [
        f"{k}: {_clip(v, 500)}" for k, v in payload.items()
        if str(k).strip().lower() not in used and str(k).strip().lower() not in TECH_KEYS and _clip(v)
    ]
    comment = "\n".join(filter(None, [values["comment"], *extras]))

    external_id = values["external_id"]
    if not external_id:
        # Нет ID от отправителя: один и тот же телефон в пределах суток (по TZ сервиса) = дубль
        bucket = now.astimezone(settings.tz).date().isoformat()
        key = _dedupe_digits(digits) or values["name"].lower()
        external_id = "auto-" + hashlib.sha256(f"{key}|{bucket}".encode()).hexdigest()[:16]

    return Lead(
        external_id=_clip(external_id, 200),
        created_at=now,
        name=values["name"],
        phone=phone,
        source=values["source"] or "Сайт",
        utm_source=values["utm_source"],
        utm_medium=values["utm_medium"],
        utm_campaign=values["utm_campaign"],
        utm_content=values["utm_content"],
        utm_term=values["utm_term"],
        fbclid=values["fbclid"],
        comment=_clip(comment, COMMENT_LIMIT),
        region=values["region"],
        ad_id=values["ad_id"],
        campaign_id=values["campaign_id"],
    )


def _parse_meta_time(value: Any) -> datetime:
    if isinstance(value, (int, float)) or (isinstance(value, str) and value.isdigit()):
        return datetime.fromtimestamp(int(value), tz=timezone.utc)
    if isinstance(value, str):
        text = value.strip()
        if text:
            try:
                dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
                return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
            except ValueError:
                pass
            for fmt in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M:%S.%f%z"):
                try:
                    return datetime.strptime(text, fmt)
                except ValueError:
                    continue
    return datetime.now(timezone.utc)


def build_meta_lead(data: dict[str, Any], leadgen_id: str) -> Lead:
    """Лид Meta (ответ Graph API или тестовый JSON в MOCK_MODE) → Lead."""
    fields: dict[str, str] = {}
    for f in data.get("field_data") or []:
        name = str(f.get("name", "")).strip().lower()
        vals = f.get("values") or []
        fields[name] = ", ".join(str(v) for v in vals) if isinstance(vals, list) else str(vals)

    name = fields.pop("full_name", "") or " ".join(
        filter(None, [fields.pop("first_name", ""), fields.pop("last_name", "")])
    )
    phone, _ = normalize_phone(fields.pop("phone_number", "") or fields.pop("phone", ""))
    extras = [f"{k}: {_clip(v, 500)}" for k, v in fields.items() if _clip(v)]
    if data.get("is_organic"):
        extras.append("органический лид (не с рекламы)")
    form = data.get("form_name") or data.get("form_id")

    return Lead(
        external_id=f"meta:{leadgen_id}",
        created_at=_parse_meta_time(data.get("created_time")),
        name=_clip(name),
        phone=phone,
        source="Meta Lead Ads" + (f" · форма {form}" if form else ""),
        utm_source="facebook",
        utm_medium="lead_ads",
        utm_campaign=_clip(data.get("campaign_name")),
        utm_content=_clip(data.get("ad_name")),
        utm_term=_clip(data.get("adset_name")),
        comment=_clip("\n".join(extras), COMMENT_LIMIT),
        region=_clip(fields.get("city") or fields.get("region") or ""),
        ad_id=_clip(data.get("ad_id")),
        campaign_id=_clip(data.get("campaign_id")),
    )


def lead_card(project: Project, lead: Lead) -> str:
    lines = [f"🔔 Новый лид · {project.name}", f"👤 {lead.name or '—'}", f"📞 {lead.phone or '—'}",
             f"📍 {lead.source or '—'}"]
    utm = " / ".join(filter(None, [lead.utm_source, lead.utm_medium]))
    campaign = " · ".join(filter(None, [lead.utm_campaign, lead.utm_content]))
    if utm or campaign:
        lines.append("🏷 " + " · ".join(filter(None, [utm, campaign])))
    if lead.comment:
        lines.append("💬 " + _clip(lead.comment, 500))
    return "\n".join(lines)


# ------------------------------------------------------------------ обработка

_sheet_locks: dict[tuple[str, str], asyncio.Lock] = defaultdict(asyncio.Lock)


def _lock_key(settings: Settings, project: Project) -> tuple[str, str]:
    """Блокировка на конкретную вкладку: два проекта могут писать в одну таблицу/лист."""
    sheet = f"mock:{project.project_id}" if settings.mock_mode else (project.google_sheet_id or project.project_id)
    return sheet, project.leads_sheet_tab_name.strip().lower()


async def process_lead(
    rt, project: Project, external_id: str, get_lead: Callable[[], Awaitable[Lead]]
) -> dict[str, Any]:
    settings, storage = rt.settings, rt.storage
    pid = project.project_id

    if settings.dry_run and not settings.mock_mode:
        lead = await get_lead()
        status = await send_message(settings, storage, rt.http, project.chat_id(settings),
                                    lead_card(project, lead), "lead", pid)
        return {"status": "dry_run", "external_id": external_id, "telegram": status, "lead": lead.to_row(settings)}

    if not storage.claim_lead(pid, external_id):
        log.info("Лид %s/%s — дубль, пропускаю", pid, external_id)
        return {"status": "duplicate", "external_id": external_id}

    try:
        lead = await get_lead()
        backend = await open_sheet(settings, project, project.leads_sheet_tab_name)
        async with _sheet_locks[_lock_key(settings, project)]:  # чтение «последней строки» + запись должны быть атомарны
            row = await asyncio.to_thread(append_lead_row, backend, lead.to_row(settings))
    except BaseException:
        storage.release_lead(pid, external_id)
        raise

    try:
        telegram = await send_message(settings, storage, rt.http, project.chat_id(settings),
                                      lead_card(project, lead), "lead", pid)
    except Exception as e:  # лид уже в таблице — не роняем вебхук из-за Telegram
        log.error("Лид %s/%s записан, но Telegram не отправлен: %s", pid, external_id, e)
        telegram = "failed"
    if project.attribution_on:
        try:
            src = "meta_leadgen" if (external_id.startswith("meta:") or lead.source == "Meta Lead Ads") else "web"
            ingest_attribution_event(
                storage,
                AttributionInput(
                    event_id=f"lead:{pid}:{external_id}",
                    project_id=pid,
                    source=src,
                    external_id=external_id,
                    ad_id=lead.ad_id or None,
                    campaign_id=lead.campaign_id or None,
                    fbclid=lead.fbclid or None,
                    phone=lead.phone or None,
                    created_at=lead.created_at,
                    raw_payload=lead.to_row(settings),
                ),
            )
        except Exception as e:
            log.warning("Атрибуция %s/%s не записана: %s", pid, external_id, e)
    # Сохраняем заявки с сайтов и Meta Lead Ads в единую базу capi_leads (для проектов с CRM и без CRM)
    try:
        lead_src = "meta_leadgen" if (external_id.startswith("meta:") or lead.source.startswith("Meta Lead Ads")) else "web"
        storage.upsert_capi_lead(
            project_id=pid,
            external_id=external_id,
            source=lead_src,
            crm_mode="manual" if project.crm_type == "none" else "crm",
            lead_name=lead.name or None,
            phone=lead.phone or None,
            phone_hash=hash_phone(lead.phone) if lead.phone else None,
            region=lead.region or None,
            ad_id=lead.ad_id or None,
            ad_name=lead.utm_content or None,
            campaign_id=lead.campaign_id or None,
            campaign_name=lead.utm_campaign or None,
            stage="new",
            currency=DISPLAY_CURRENCY,
            created_at=lead.created_at.astimezone(timezone.utc).isoformat(timespec="seconds"),
        )
    except Exception as e:
        log.warning("Запись %s/%s в capi_leads не удалась: %s", pid, external_id, e)
    log.info("Лид %s/%s записан в «%s», строка %s", pid, external_id, project.leads_sheet_tab_name, row)
    return {"status": "ok", "external_id": external_id, "row": row, "telegram": telegram}


def _disabled(project: Project) -> dict[str, Any]:
    """features.leads_webhook = false: ничего не пишем и не шлём, отвечаем 200 —
    иначе Tilda / Meta будут бесконечно повторять доставку."""
    log.info("Лид для %s skipped (feature disabled: leads_webhook)", project.project_id)
    return {"status": "disabled", "project_id": project.project_id}


def _error(e: Exception) -> JSONResponse:
    # Подробности — только в лог: эндпоинт публичный, текст ошибки может содержать внутренние детали
    log.exception("Ошибка обработки лида")
    return JSONResponse({"status": "error", "detail": "внутренняя ошибка, см. лог сервиса"}, status_code=500)


# ------------------------------------------------------------------ сайт / Tilda / квизы

@router.post("/lead/{project_id}")
async def receive_lead(project_id: str, request: Request):
    """Универсальный приёмник заявки: JSON или form-urlencoded."""
    rt = _rt(request)
    project = _project(rt.settings, project_id)
    payload = _parse_payload(await _read_body(request), request.headers.get("content-type", ""))
    _check_secret(project, request, payload)
    if not project.features.leads_webhook:
        return _disabled(project)

    if {str(k).lower() for k in payload} <= {"test", "secret"} and payload:
        return {"status": "test_ok"}  # Tilda шлёт test=test при подключении вебхука

    lead = build_site_lead(payload, rt.settings)

    async def get_lead() -> Lead:
        return lead

    try:
        return await process_lead(rt, project, lead.external_id, get_lead)
    except Exception as e:
        return _error(e)


# ------------------------------------------------------------------ Meta Lead Ads

def _verify_challenge(request: Request, expected: str | None) -> PlainTextResponse:
    q = request.query_params
    token = q.get("hub.verify_token") or ""
    if (
        expected
        and q.get("hub.mode") == "subscribe"
        and hmac.compare_digest(token.encode(), expected.encode())
    ):
        return PlainTextResponse(q.get("hub.challenge") or "")
    raise HTTPException(status_code=403, detail="Верификация не пройдена")


def _verify_signature(settings: Settings, request: Request, body: bytes) -> None:
    """X-Hub-Signature-256 = HMAC-SHA256(App Secret, тело). Проверяется, если задан META_APP_SECRET."""
    if not settings.meta_app_secret:
        return
    header = request.headers.get("x-hub-signature-256", "")
    expected = "sha256=" + hmac.new(settings.meta_app_secret.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(header.encode(), expected.encode()):
        raise HTTPException(status_code=403, detail="Неверная подпись X-Hub-Signature-256")


def _meta_items(payload: dict[str, Any], mock: bool) -> list[tuple[str | None, dict[str, Any]]]:
    """[(page_id, value)] для всех событий leadgen. В MOCK_MODE принимается и «голый» лид с field_data."""
    items = []
    for entry in payload.get("entry") or []:
        for change in entry.get("changes") or []:
            if change.get("field") == "leadgen" and isinstance(change.get("value"), dict):
                value = change["value"]
                items.append((str(value.get("page_id") or entry.get("id") or "") or None, value))
    if not items and mock and "field_data" in payload:
        items.append((str(payload.get("page_id") or "") or None, payload))
    return items


async def _handle_meta(rt, payload: dict[str, Any], resolve: Callable[[str | None], Project | None]) -> JSONResponse:
    settings = rt.settings
    results, failed = [], False
    for page_id, value in _meta_items(payload, settings.mock_mode):
        project = resolve(page_id)
        if project is None:
            results.append({"status": "skipped", "reason": f"нет проекта для page_id={page_id}"})
            continue
        if not project.features.leads_webhook:
            results.append(_disabled(project))
            continue
        leadgen_id = str(value.get("leadgen_id") or value.get("id") or "")
        if not leadgen_id:
            if not settings.mock_mode:
                results.append({"status": "skipped", "reason": "нет leadgen_id"})
                continue
            leadgen_id = "mock-" + hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:12]

        async def get_lead(project=project, value=value, leadgen_id=leadgen_id) -> Lead:
            if settings.mock_mode:
                return build_meta_lead(value, leadgen_id)  # тестовый JSON без запроса к Graph API
            token = project.meta_page_access_token or project.meta_token(settings)
            if not token:
                raise ValueError("нет токена для чтения лидов (meta_page_access_token / META_ACCESS_TOKEN)")
            data = await MetaClient(token, settings.meta_api_version, rt.http).fetch_lead(leadgen_id)
            return build_meta_lead(data, leadgen_id)

        try:
            res = await process_lead(rt, project, f"meta:{leadgen_id}", get_lead)
        except Exception as e:
            log.exception("Лид Meta %s не обработан", leadgen_id)
            failed = True
            res = {"status": "error", "external_id": f"meta:{leadgen_id}", "detail": "внутренняя ошибка, см. лог сервиса"}
        results.append({"project_id": project.project_id, **res})
    # 500 → Meta повторит доставку; уже записанные лиды при повторе станут duplicate
    return JSONResponse({"status": "error" if failed else "ok", "results": results}, status_code=500 if failed else 200)


@router.get("/meta/{project_id}")
async def meta_verify(project_id: str, request: Request):
    project = _project(_rt(request).settings, project_id)
    return _verify_challenge(request, project.meta_verify_token)


@router.post("/meta/{project_id}")
async def meta_receive(project_id: str, request: Request):
    rt = _rt(request)
    project = _project(rt.settings, project_id)
    body = await _read_body(request)
    _verify_signature(rt.settings, request, body)
    if not project.features.leads_webhook:
        return _disabled(project)
    payload = _parse_payload(body, "application/json")
    return await _handle_meta(rt, payload, lambda page_id: project)


# Общий вебхук на всё приложение Meta: у приложения один Callback URL на объект page,
# поэтому для агентства удобнее один адрес, а проект определяется по page_id (поле meta_page_id).
@router.get("/meta")
async def meta_verify_shared(request: Request):
    return _verify_challenge(request, _rt(request).settings.meta_verify_token)


@router.post("/meta")
async def meta_receive_shared(request: Request):
    rt = _rt(request)
    body = await _read_body(request)
    _verify_signature(rt.settings, request, body)
    payload = _parse_payload(body, "application/json")
    by_page = {p.meta_page_id: p for p in load_projects(rt.settings) if p.meta_page_id}
    return await _handle_meta(rt, payload, lambda page_id: by_page.get(page_id or ""))


# ------------------------------------------------------------------ WhatsApp / Instagram (из agent-web)

class WaIgEventIn(BaseModel):
    event_id: str
    project_id: str | None = None
    source: Literal["whatsapp", "instagram", "web", "meta_leadgen", "crm"] = "whatsapp"
    event_type: Literal["inbound_message", "lead_captured", "qualified_lead", "purchase", "sale_cancelled"] = "inbound_message"
    platform_user_id: str
    name: str | None = None
    phone: str | None = None
    phone_hash: str | None = None
    region: str | None = None
    ad_id: str | None = None
    ad_name: str | None = None
    campaign_id: str | None = None
    campaign_name: str | None = None
    ctwa_clid: str | None = None
    page_id: str | None = None
    meta_lead_id: str | None = None
    source_id: str | None = None
    stage: str | None = None
    value: float | None = None
    currency: str | None = None
    crm_mode: Literal["crm", "manual"] = "crm"
    timestamp: str | None = None
    raw_referral: dict[str, Any] | None = None


def _check_api_key(settings: Settings, request: Request) -> None:
    if not settings.api_token:
        raise HTTPException(status_code=403, detail="API_TOKEN не настроен")
    provided = request.headers.get("x-api-key") or ""
    if not provided or not hmac.compare_digest(provided.encode(), settings.api_token.encode()):
        raise HTTPException(status_code=403, detail="Неверный X-API-Key")


def _cancel_sale(storage, project_id: str, external_id: str, event: WaIgEventIn) -> dict[str, Any]:
    """Сделку вернули из «Успешно»: убираем доход. Отозвать покупку, уже отправленную в Meta, нельзя."""
    lead = storage.find_capi_lead_by_external(project_id, external_id)
    p_hash = event.phone_hash or (hash_phone(event.phone) if event.phone else None)
    if not lead and p_hash:
        lead = storage.find_capi_lead_by_phone_hash(project_id, p_hash)
    base = {"event_id": event.event_id, "project_id": project_id, "lead_id": lead["id"] if lead else None}
    if not lead or lead["stage"] != "won":
        return {**base, "status": "unchanged"}
    stage = event.stage if event.stage in ("new", "in_progress", "qualified", "lost") else "in_progress"
    storage.update_capi_lead_stage(lead["id"], stage=stage, value=0.0)
    return {**base, "status": "cancelled"}


@router.post("/wa-ig/{project_id}")
async def receive_wa_ig_event(project_id: str, event: WaIgEventIn, request: Request):
    """Принимает события диалогов, атрибуции и конверсий (qualified_lead / purchase) из CRM и agent-web."""
    rt = _rt(request)
    _check_api_key(rt.settings, request)
    project = _project(rt.settings, project_id)

    external_id = f"{event.source}:{event.platform_user_id}"
    if event.event_type == "sale_cancelled":
        return _cancel_sale(rt.storage, project.project_id, external_id, event)
    created_at = _parse_meta_time(event.timestamp) if event.timestamp else datetime.now(timezone.utc)
    p_hash = event.phone_hash or (hash_phone(event.phone) if event.phone else None)

    # Сначала находим/обновляем заявку, чтобы сохранить канонический capi_event_id и effective_source
    existing_lead = rt.storage.find_capi_lead_by_external(project.project_id, external_id)
    if not existing_lead and p_hash and event.event_type in ("qualified_lead", "purchase"):
        existing_lead = rt.storage.find_capi_lead_by_phone_hash(project.project_id, p_hash)

    lead_ext_id = existing_lead["external_id"] if existing_lead else external_id
    effective_source = (
        "whatsapp"
        if (event.source == "crm" and (event.ctwa_clid or (existing_lead or {}).get("ctwa_clid")))
        else event.source
    )
    effective_qual_name = (
        project.whatsapp_qualified_event(rt.settings)
        if effective_source == "whatsapp"
        else "Lead"
    )
    raw_event_name = (
        "Purchase"
        if event.event_type == "purchase"
        else (effective_qual_name if event.event_type == "qualified_lead" else None)
    )
    raw_payload: dict[str, Any] = {
        "event_type": event.event_type,
        "platform_user_id": event.platform_user_id,
        "phone": event.phone,
        "ctwa_clid": event.ctwa_clid,
        "page_id": event.page_id,
        "meta_lead_id": event.meta_lead_id,
        "source_id": event.source_id,
        "stage": event.stage,
        "value": float(event.value or 0.0),
        "currency": (event.currency or DISPLAY_CURRENCY).upper(),
        "messaging_channel": effective_source if effective_source in ("whatsapp", "instagram") else None,
        "raw_referral": event.raw_referral or {},
    }
    if raw_event_name:
        raw_payload["event_name"] = raw_event_name

    # Синхронизируем заявку в единую базу capi_leads
    stage_map = {
        "inbound_message": "new",
        "lead_captured": "new",
        "qualified_lead": "qualified",
        "purchase": "won",
    }
    lead_stage = stage_map.get(event.event_type, "new")
    lead_row = rt.storage.upsert_capi_lead(
        project_id=project.project_id,
        external_id=lead_ext_id,
        source=event.source if event.source in ("whatsapp", "instagram", "web", "meta_leadgen", "crm") else "whatsapp",
        crm_mode=event.crm_mode,
        lead_name=event.name,
        phone=event.phone,
        phone_hash=p_hash,
        region=event.region,
        ad_id=event.ad_id,
        ad_name=event.ad_name,
        campaign_id=event.campaign_id,
        campaign_name=event.campaign_name,
        ctwa_clid=event.ctwa_clid,
        stage=lead_stage,
        value=float(event.value or 0.0) if event.event_type == "purchase" else None,
        currency=(event.currency or DISPLAY_CURRENCY).upper(),
        # Дата продажи — когда её закрыли, а не когда событие дошло: очередь могла задержаться
        closed_at=(
            created_at.astimezone(timezone.utc).isoformat(timespec="seconds")
            if event.event_type == "purchase"
            else None
        ),
        created_at=existing_lead["created_at"] if existing_lead else created_at.astimezone(timezone.utc).isoformat(timespec="seconds"),
        # Переход по рекламе виден только из самой переписки и форм, не из событий CRM
        ad_click_at=(
            created_at.astimezone(timezone.utc).isoformat(timespec="seconds")
            if event.source != "crm" and event.event_type in ("inbound_message", "lead_captured")
            else None
        ),
    )

    # Продажа без суммы (0) должна заменить прежнюю сумму, а upsert нули пропускает
    if event.event_type == "purchase" and event.value == 0 and lead_row["value"]:
        lead_row = rt.storage.update_capi_lead_stage(lead_row["id"], value=0.0) or lead_row

    raw_payload["capi_lead_id"] = lead_row["id"]
    target_stage: Literal["qualified", "won"] | None = None
    if event.event_type in ("qualified_lead", "purchase"):
        target_stage = "won" if event.event_type == "purchase" else "qualified"
        raw_payload["capi_event_id"] = f"capi:{project.project_id}:lead:{lead_row['id']}:{target_stage}"

    inserted = ingest_attribution_event(
        rt.storage,
        AttributionInput(
            event_id=event.event_id,
            project_id=project.project_id,
            source=event.source,
            external_id=lead_ext_id,
            ad_id=event.ad_id,
            campaign_id=event.campaign_id,
            phone=event.phone,
            value=float(event.value or 0.0),
            currency=(event.currency or DISPLAY_CURRENCY).upper(),
            event_name=raw_event_name or "Lead",
            created_at=created_at,
            raw_payload=raw_payload,
        ),
    )

    phone_updated = 0
    if p_hash:
        phone_updated = rt.storage.update_attribution_phone_hash(
            project.project_id, lead_ext_id, p_hash
        )

    capi_result: dict[str, Any] | None = None
    if target_stage is not None:
        capi_result = await dispatch_lead_capi_conversion(
            rt.settings,
            rt.storage,
            rt.http,
            project,
            lead_row,
            target_stage,
            event_time=created_at,
            preserve_higher_stage=True,
            page_id=event.page_id,
            meta_lead_id=event.meta_lead_id,
        )

    return {
        "status": "ok" if inserted else "duplicate",
        "event_id": event.event_id,
        "project_id": project.project_id,
        "lead_id": lead_row["id"],
        "phone_updated": phone_updated,
        "capi": capi_result,
    }
