"""Отправка сообщений в Telegram (Bot API). В MOCK_MODE / DRY_RUN сообщения только логируются в outbox."""
from __future__ import annotations

import asyncio
import logging

import httpx

from app.config import Settings
from app.storage import Storage

log = logging.getLogger(__name__)

TELEGRAM_LIMIT = 4000  # реальный лимит 4096, оставляем запас


class TelegramError(Exception):
    pass


def split_text(text: str, limit: int = TELEGRAM_LIMIT) -> list[str]:
    chunks, current = [], ""
    for line in text.splitlines(keepends=True):
        while len(line) > limit:  # очень длинная строка
            if current:
                chunks.append(current)
                current = ""
            chunks.append(line[:limit])
            line = line[limit:]
        if len(current) + len(line) > limit:
            chunks.append(current)
            current = ""
        current += line
    if current:
        chunks.append(current)
    return chunks or [""]


async def send_message(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    chat_id: str | None,
    text: str,
    kind: str,
    project_id: str | None = None,
) -> str:
    """Возвращает статус: sent | mock | dry_run. При ошибке — исключение."""
    if settings.mock_mode or settings.dry_run:
        status = "mock" if settings.mock_mode else "dry_run"
        storage.add_outbox(kind, project_id, chat_id, status, text)
        log.info("[%s] Telegram → %s:\n%s", status.upper(), chat_id, text)
        return status

    if not settings.telegram_bot_token:
        raise TelegramError("не задан TELEGRAM_BOT_TOKEN")
    if not chat_id:
        raise TelegramError("не задан telegram_chat_id (или TELEGRAM_DEFAULT_CHAT_ID)")

    url = f"https://api.telegram.org/bot{settings.telegram_bot_token}/sendMessage"
    try:
        for chunk in split_text(text):
            await _post_with_retry(http, url, {"chat_id": chat_id, "text": chunk, "link_preview_options": {"is_disabled": True}})
    except Exception as e:
        storage.add_outbox(kind, project_id, chat_id, "failed", text)
        raise TelegramError(str(e)) from e
    storage.add_outbox(kind, project_id, chat_id, "sent", text)
    return "sent"


async def _post_with_retry(http: httpx.AsyncClient, url: str, payload: dict) -> None:
    for attempt in range(3):
        try:
            resp = await http.post(url, json=payload, timeout=30)
        except httpx.TransportError as e:
            if attempt == 2:
                raise TelegramError(f"network error: {type(e).__name__}") from None
            await asyncio.sleep(2 ** attempt)
            continue
        body = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
        if resp.status_code == 200 and body.get("ok"):
            return
        if resp.status_code == 429:
            retry_after = (body.get("parameters") or {}).get("retry_after", 5)
            await asyncio.sleep(min(int(retry_after), 60))
            continue
        # токен в URL — не логируем url, только описание ошибки
        raise TelegramError(f"HTTP {resp.status_code}: {body.get('description', resp.text[:200])}")
    raise TelegramError("Telegram: превышено число попыток")
