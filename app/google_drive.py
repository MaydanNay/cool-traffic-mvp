"""Работа с Google Drive и Google Sheets для автоматического онбординга клиента."""
from __future__ import annotations

import asyncio
import json
import logging
import re
from pathlib import Path
from typing import Any

import httpx
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2.service_account import Credentials

from app.config import Settings

log = logging.getLogger(__name__)

DRIVE_API = "https://www.googleapis.com/drive/v3/files"
SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets"
SCOPES = ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/spreadsheets"]
SUBFOLDERS = ("Креативы", "Отчёты", "Документы")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _get_access_token(settings: Settings) -> str:
    """Получает OAuth2 access_token сервис-аккаунта Google."""
    if settings.google_service_account_json:
        info = json.loads(settings.google_service_account_json)
        creds = Credentials.from_service_account_info(info, scopes=SCOPES)
    elif settings.google_service_account_file and Path(settings.google_service_account_file).exists():
        creds = Credentials.from_service_account_file(settings.google_service_account_file, scopes=SCOPES)
    else:
        raise RuntimeError("Не задан Google Service Account (GOOGLE_SERVICE_ACCOUNT_FILE или _JSON)")
    creds.refresh(GoogleAuthRequest())
    return creds.token


async def _drive_create_folder(
    http: httpx.AsyncClient, headers: dict[str, str], name: str, parent_id: str | None
) -> str:
    body: dict[str, Any] = {"name": name, "mimeType": "application/vnd.google-apps.folder"}
    if parent_id:
        body["parents"] = [parent_id]
    r = await http.post(f"{DRIVE_API}?supportsAllDrives=true", headers=headers, json=body, timeout=20)
    r.raise_for_status()
    return r.json()["id"]


async def _drive_share_writer(
    http: httpx.AsyncClient, headers: dict[str, str], file_id: str, email: str
) -> dict[str, Any]:
    if not EMAIL_RE.match(email):
        return {"email": email, "status": "skipped_invalid"}
    try:
        r = await http.post(
            f"{DRIVE_API}/{file_id}/permissions?supportsAllDrives=true&sendNotificationEmail=false",
            headers=headers,
            json={"type": "user", "role": "writer", "emailAddress": email},
            timeout=15,
        )
        if 200 <= r.status_code < 300:
            return {"email": email, "status": "shared"}
        return {"email": email, "status": "failed", "error": f"HTTP {r.status_code}"}
    except Exception as e:
        return {"email": email, "status": "failed", "error": type(e).__name__}


async def provision_client_workspace(
    settings: Settings,
    http: httpx.AsyncClient,
    *,
    project_id: str,
    client_name: str,
    extra_share_emails: list[str] | None = None,
) -> dict[str, Any]:
    """Создаёт папку клиента, подпапки и таблицу РНП (из шаблона или пустую).

    В MOCK_MODE и DRY_RUN не обращается к Google API и возвращает предсказуемые ID.
    """
    raw_emails = [e.strip() for e in (settings.google_share_emails or "").split(",") if e.strip()]
    for e in extra_share_emails or []:
        if e and e.strip() and e.strip() not in raw_emails:
            raw_emails.append(e.strip())

    if settings.mock_mode or settings.dry_run:
        mode = "mock" if settings.mock_mode else "dry_run"
        folder_id = f"{mode}-folder-{project_id}"
        sheet_id = f"{mode}-sheet-{project_id}"
        subfolders = {name: f"{mode}-sub-{idx}-{project_id}" for idx, name in enumerate(SUBFOLDERS, 1)}
        share_results = [
            {"email": em, "status": mode if EMAIL_RE.match(em) else "skipped_invalid"}
            for em in raw_emails
        ]
        return {
            "mode": mode,
            "folder_id": folder_id,
            "folder_url": f"https://drive.google.com/drive/folders/{folder_id}",
            "subfolders": subfolders,
            "sheet_id": sheet_id,
            "sheet_url": f"https://docs.google.com/spreadsheets/d/{sheet_id}",
            "template_used": bool(settings.rnp_template_sheet_id),
            "shared": share_results,
        }

    token = await asyncio.to_thread(_get_access_token, settings)
    headers = {"Authorization": f"Bearer {token}"}

    folder_id = await _drive_create_folder(http, headers, client_name, settings.drive_root_folder_id)
    subfolders: dict[str, str] = {}
    for sub in SUBFOLDERS:
        subfolders[sub] = await _drive_create_folder(http, headers, sub, folder_id)

    sheet_title = f"РНП — {client_name}"
    if settings.rnp_template_sheet_id:
        r = await http.post(
            f"{DRIVE_API}/{settings.rnp_template_sheet_id}/copy?supportsAllDrives=true",
            headers=headers,
            json={"name": sheet_title, "parents": [folder_id]},
            timeout=25,
        )
        r.raise_for_status()
        sheet_id = r.json()["id"]
    else:
        r = await http.post(
            SHEETS_API,
            headers=headers,
            json={
                "properties": {"title": sheet_title},
                "sheets": [{"properties": {"title": "РНП"}}, {"properties": {"title": "Лиды"}}],
            },
            timeout=25,
        )
        r.raise_for_status()
        sheet_id = r.json()["spreadsheetId"]
        # Перемещаем созданную таблицу в папку клиента
        await http.patch(
            f"{DRIVE_API}/{sheet_id}?addParents={folder_id}&supportsAllDrives=true",
            headers=headers,
            timeout=15,
        )

    share_results = []
    for em in raw_emails:
        share_results.append(await _drive_share_writer(http, headers, folder_id, em))
        await _drive_share_writer(http, headers, sheet_id, em)

    return {
        "mode": "live",
        "folder_id": folder_id,
        "folder_url": f"https://drive.google.com/drive/folders/{folder_id}",
        "subfolders": subfolders,
        "sheet_id": sheet_id,
        "sheet_url": f"https://docs.google.com/spreadsheets/d/{sheet_id}",
        "template_used": bool(settings.rnp_template_sheet_id),
        "shared": share_results,
    }
