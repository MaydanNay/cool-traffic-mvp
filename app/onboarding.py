"""Автоматический онбординг нового клиента по брифу."""
from __future__ import annotations

import hashlib
import json
import logging
import re
from typing import Any, Literal

import httpx
import yaml
from pydantic import BaseModel, Field

from app.config import Settings
from app.google_drive import provision_client_workspace
from app.notifier import send_message
from app.storage import Storage

log = logging.getLogger(__name__)

_TRANSLIT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo",
    "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
    "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
    "ф": "f", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch",
    "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
}


def slugify_project_id(text: str) -> str:
    """Генерирует латинский slug project_id из названия клиента (включая кириллицу)."""
    out = []
    for ch in (text or "").strip().lower():
        if ch in _TRANSLIT:
            out.append(_TRANSLIT[ch])
        elif ch.isascii() and ch.isalnum():
            out.append(ch)
        else:
            out.append("-")
    slug = re.sub(r"-{2,}", "-", "".join(out)).strip("-")
    return slug or "client-project"


class OnboardingBrief(BaseModel):
    """Входная схема брифа для автоматического онбординга клиента."""

    brief_id: str | None = None
    client_name: str = Field(min_length=1)
    project_id: str | None = None
    niche: str = ""
    meta_ad_account_id: str | None = None
    budget_monthly: float | None = None
    target_cpl: float | None = None
    manager_tg_ids: list[str] = Field(default_factory=list)
    crm_type: Literal["none", "altegio", "amocrm"] = "none"
    features: dict[str, bool] | None = None
    contact_phone: str | None = None
    contact_email: str | None = None


def resolve_brief_id(brief: OnboardingBrief) -> str:
    """Возвращает переданный brief_id или детерминированный ключ из email/телефона + названия."""
    if brief.brief_id and brief.brief_id.strip():
        return brief.brief_id.strip()
    identity = (brief.contact_email or brief.contact_phone or "").strip().lower()
    raw = f"{identity}|{brief.client_name.strip().lower()}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
    return f"brief-{digest}"


def build_starter_tasks(brief: OnboardingBrief) -> list[str]:
    """Формирует стартовый чек-лист задач для команды запуска."""
    tasks = [
        "Запросить доступы в Meta Business Manager (рекламный кабинет и страница)",
        "Проверить Meta Pixel и при необходимости настроить CAPI (test_event_code)",
        "Настроить приём заявок (Meta Lead Ads / вебхук Tilda или сайта)",
        f"Сверить воронку и этапы сделок в CRM ({brief.crm_type})",
        "Провести первый тестовый прогон РНП и проверить заполнение листа «РНП»",
    ]
    return tasks


def build_yaml_snippet(brief: OnboardingBrief, project_id: str, sheet_id: str | None) -> str:
    """Генерирует готовый YAML-фрагмент для добавления проекта в projects.yaml."""
    features = brief.features if brief.features is not None else {
        "rnp": True,
        "alerts": True,
        "weekly_report": True,
        "leads_webhook": True,
    }
    entry: dict[str, Any] = {
        "project_id": project_id,
        "name": brief.client_name,
        "currency": "RUB",
        "meta_ad_account_id": brief.meta_ad_account_id or "act_REPLACE_ME",
        "crm_type": brief.crm_type,
        "google_sheet_id": sheet_id or "REPLACE_ME",
        "alert_rules": {
            "max_cpl": brief.target_cpl if brief.target_cpl is not None else 1000,
            "min_spend": 500,
            "no_leads_hours": 24,
        },
        "features": features,
    }
    return yaml.safe_dump({"projects": [entry]}, allow_unicode=True, sort_keys=False)


def _format_brief_card(
    brief: OnboardingBrief,
    project_id: str,
    drive_res: dict[str, Any],
    tasks: list[str],
    include_bind_hint: bool,
) -> str:
    lines = [
        f"Новый клиент: {brief.client_name} ({project_id})",
        f"Ниша: {brief.niche or '—'} | CRM: {brief.crm_type}",
        f"Бюджет/мес: {brief.budget_monthly or '—'} | Целевой CPL: {brief.target_cpl or '—'}",
        f"Папка Drive: {drive_res.get('folder_url')}",
        f"Таблица РНП: {drive_res.get('sheet_url')}",
    ]
    if brief.manager_tg_ids:
        lines.append("Менеджеры: " + ", ".join(brief.manager_tg_ids))
    lines.append("\nСтартовый чек-лист:")
    for idx, t in enumerate(tasks, 1):
        lines.append(f"{idx}. {t}")
    if include_bind_hint:
        lines.append(f"\nПривязка чата: /bind {project_id}")
    return "\n".join(lines)


async def _notify_telegram_onboarding(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    brief: OnboardingBrief,
    project_id: str,
    drive_res: dict[str, Any],
    tasks: list[str],
) -> dict[str, Any]:
    """Создаёт Forum Topic (если задан TELEGRAM_FORUM_GROUP_ID) или шлёт в admin-чат."""
    forum_id = settings.telegram_forum_group_id
    admin_id = settings.telegram_admin_chat_id or settings.telegram_default_chat_id

    if forum_id:
        text = _format_brief_card(brief, project_id, drive_res, tasks, include_bind_hint=False)
        if settings.mock_mode or settings.dry_run:
            mode = "mock" if settings.mock_mode else "dry_run"
            topic_id = f"{mode}-topic-{project_id}"
            storage.add_outbox("onboarding", project_id, f"{forum_id}#{topic_id}", mode, text)
            return {"mode": mode, "chat_id": forum_id, "topic_id": topic_id}

        token = settings.telegram_bot_token
        if not token:
            return {"mode": "skipped", "error": "TELEGRAM_BOT_TOKEN не задан"}

        try:
            r = await http.post(
                f"https://api.telegram.org/bot{token}/createForumTopic",
                json={"chat_id": forum_id, "name": brief.client_name[:120]},
                timeout=15,
            )
            data = r.json()
            if r.status_code != 200 or not data.get("ok"):
                return {"mode": "failed", "error": data.get("description") or f"HTTP {r.status_code}"}

            topic_id = str(data["result"]["message_thread_id"])
            msg_res = await http.post(
                f"https://api.telegram.org/bot{token}/sendMessage",
                json={"chat_id": forum_id, "message_thread_id": int(topic_id), "text": text},
                timeout=15,
            )
            msg_data = msg_res.json()
            if msg_res.status_code == 200 and msg_data.get("ok"):
                msg_id = msg_data["result"]["message_id"]
                await http.post(
                    f"https://api.telegram.org/bot{token}/pinChatMessage",
                    json={"chat_id": forum_id, "message_id": msg_id, "disable_notification": True},
                    timeout=10,
                )
                storage.add_outbox("onboarding", project_id, f"{forum_id}#{topic_id}", "sent", text)
                return {"mode": "sent", "chat_id": forum_id, "topic_id": topic_id}
            return {"mode": "failed", "topic_id": topic_id, "error": msg_data.get("description")}
        except Exception as e:
            return {"mode": "failed", "error": f"{type(e).__name__}: ошибка соединения с Telegram API"}

    text = _format_brief_card(brief, project_id, drive_res, tasks, include_bind_hint=True)
    delivery = await send_message(settings, storage, http, admin_id, text, "onboarding", project_id)
    return {"mode": delivery, "chat_id": admin_id, "topic_id": None}


async def run_onboarding(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    brief: OnboardingBrief,
) -> dict[str, Any]:
    """Выполняет идемпотентный онбординг клиента по брифу."""
    brief_id = resolve_brief_id(brief)
    current_mode = "mock" if settings.mock_mode else ("dry_run" if settings.dry_run else "ok")
    existing = storage.get_onboarding_run(brief_id)
    if existing and existing.get("status") in ("ok", current_mode):
        return {
            "status": "duplicate",
            "idempotent_replay": True,
            "brief_id": brief_id,
            "project_id": existing["project_id"],
            "client_name": existing["client_name"],
            "drive_folder_id": existing.get("drive_folder_id"),
            "drive_folder_url": f"https://drive.google.com/drive/folders/{existing['drive_folder_id']}" if existing.get("drive_folder_id") else None,
            "sheet_id": existing.get("sheet_id"),
            "sheet_url": f"https://docs.google.com/spreadsheets/d/{existing['sheet_id']}" if existing.get("sheet_id") else None,
            "telegram_topic_id": existing.get("telegram_topic_id"),
            "tasks": json.loads(existing.get("tasks_json") or "[]"),
            "yaml_snippet": existing.get("yaml_snippet") or "",
        }

    project_id = slugify_project_id(brief.project_id) if brief.project_id else slugify_project_id(brief.client_name)
    tasks = build_starter_tasks(brief)

    extra_emails = [brief.contact_email] if brief.contact_email else []
    drive_res = await provision_client_workspace(
        settings,
        http,
        project_id=project_id,
        client_name=brief.client_name,
        extra_share_emails=extra_emails,
    )
    tg_res = await _notify_telegram_onboarding(settings, storage, http, brief, project_id, drive_res, tasks)
    yaml_snippet = build_yaml_snippet(brief, project_id, drive_res.get("sheet_id"))

    status = "mock" if settings.mock_mode else ("dry_run" if settings.dry_run else "ok")
    storage.save_onboarding_run(
        brief_id=brief_id,
        project_id=project_id,
        client_name=brief.client_name,
        status=status,
        drive_folder_id=drive_res.get("folder_id"),
        sheet_id=drive_res.get("sheet_id"),
        telegram_topic_id=tg_res.get("topic_id"),
        tasks=tasks,
        yaml_snippet=yaml_snippet,
        error=tg_res.get("error"),
    )

    return {
        "status": status,
        "idempotent_replay": False,
        "brief_id": brief_id,
        "project_id": project_id,
        "client_name": brief.client_name,
        "drive_folder_id": drive_res.get("folder_id"),
        "drive_folder_url": drive_res.get("folder_url"),
        "subfolders": drive_res.get("subfolders"),
        "sheet_id": drive_res.get("sheet_id"),
        "sheet_url": drive_res.get("sheet_url"),
        "shared": drive_res.get("shared"),
        "telegram": tg_res,
        "telegram_topic_id": tg_res.get("topic_id"),
        "tasks": tasks,
        "yaml_snippet": yaml_snippet,
    }
