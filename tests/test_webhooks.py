"""Приём лидов: сайт/Tilda/квиз и Meta Lead Ads, дедупликация, секреты, MOCK_MODE / DRY_RUN."""
from __future__ import annotations

import hashlib
import hmac
import json
import shutil
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture()
def env(tmp_path, monkeypatch):
    shutil.copy(ROOT / "projects.yaml", tmp_path / "projects.yaml")
    values = {
        "MOCK_MODE": "true", "DRY_RUN": "false", "SCHEDULER_ENABLED": "false", "API_TOKEN": "",
        "PROJECTS_FILE": str(tmp_path / "projects.yaml"), "STATE_DB_PATH": str(tmp_path / "state.db"),
        "MOCK_DATA_DIR": str(tmp_path / "mock"), "TZ": "Europe/Moscow",
        "WEBHOOK_SECRET_DENTAL": "", "META_VERIFY_TOKEN_DENTAL": "", "META_APP_SECRET": "", "META_VERIFY_TOKEN": "",
    }
    for k, v in values.items():
        monkeypatch.setenv(k, v)
    return tmp_path


@pytest.fixture()
def client(env):
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        yield c


def leads_sheet(tmp_path, project_id="fitness_kzn"):
    from app.sheets import MockSheetBackend

    return MockSheetBackend(tmp_path / "mock" / "sheets" / f"{project_id}__Лиды.json").get_values()


LEAD = {
    "external_id": "tilda-1001", "name": "Анна", "phone": "+7 (999) 123-45-67", "source": "Квиз «Абонемент»",
    "utm_source": "facebook", "utm_medium": "cpc", "utm_campaign": "winter", "utm_content": "video1",
    "utm_term": "lal3", "fbclid": "IwAR0abc", "comment": "Перезвонить после 18:00",
}


def test_lead_accepted_and_duplicate_rejected(client, env):
    r1 = client.post("/webhooks/lead/fitness_kzn", json=LEAD)
    assert r1.status_code == 200, r1.text
    assert r1.json() == {"status": "ok", "external_id": "tilda-1001", "row": 2, "telegram": "mock"}

    r2 = client.post("/webhooks/lead/fitness_kzn", json=LEAD)
    assert r2.json() == {"status": "duplicate", "external_id": "tilda-1001"}

    rows = leads_sheet(env)
    assert rows[0] == ["Дата/время", "Имя", "Телефон", "Источник", "UTM Source", "UTM Medium", "UTM Campaign",
                       "UTM Content", "UTM Term", "fbclid", "Комментарий", "External ID"]
    assert len(rows) == 2  # заголовок + ровно одна строка
    assert rows[1][1:] == ["Анна", "+79991234567", "Квиз «Абонемент»", "facebook", "cpc", "winter", "video1",
                           "lal3", "IwAR0abc", "Перезвонить после 18:00", "tilda-1001"]

    leads_msgs = [m for m in client.get("/outbox").json() if m["kind"] == "lead"]
    assert len(leads_msgs) == 1  # дубль не отправлен в Telegram
    assert "Анна" in leads_msgs[0]["text"] and "+79991234567" in leads_msgs[0]["text"]
    assert leads_msgs[0]["chat_id"] == "-1001112223334"


def test_auto_external_id_dedupes_same_phone(client, env):
    a = client.post("/webhooks/lead/fitness_kzn", json={"name": "Иван", "phone": "8 900 000-11-22"}).json()
    b = client.post("/webhooks/lead/fitness_kzn", json={"name": "Иван П.", "phone": "89000001122"}).json()
    c = client.post("/webhooks/lead/fitness_kzn", json={"name": "Пётр", "phone": "89000003344"}).json()
    assert a["status"] == "ok" and a["external_id"].startswith("auto-")
    assert b == {"status": "duplicate", "external_id": a["external_id"]}
    assert c["status"] == "ok" and c["row"] == 3


def test_tilda_form_urlencoded_and_test_ping(client, env):
    assert client.post("/webhooks/lead/fitness_kzn", data={"test": "test"}).json() == {"status": "test_ok"}
    r = client.post("/webhooks/lead/fitness_kzn", data={
        "Name": "Ольга", "Phone": "+7 912 000 00 00", "tranid": "8812345:1", "formname": "Заявка с лендинга",
        "Сколько раз в неделю": "3", "utm_campaign": "promo",
    }).json()
    assert r["status"] == "ok" and r["external_id"] == "8812345:1"
    row = leads_sheet(env)[1]
    assert row[1:4] == ["Ольга", "+79120000000", "Заявка с лендинга"]
    assert row[6] == "promo"
    assert "Сколько раз в неделю: 3" in row[10]  # прочие поля формы → комментарий


def test_formula_injection_written_as_text(client, env):
    r = client.post("/webhooks/lead/fitness_kzn", json={"name": '=HYPERLINK("http://evil")', "phone": "1"}).json()
    assert r["status"] == "ok"
    assert leads_sheet(env)[1][1] == '=HYPERLINK("http://evil")'


def test_google_backend_writes_leads_raw():
    """В реальной таблице лиды пишутся RAW (не USER_ENTERED): формулы и «+7…» остаются текстом."""
    from app.sheets import GoogleSheetBackend, append_lead_row

    class WS:
        row_count, col_count = 10, 20
        calls = []

        def get_all_values(self, **kw):
            return []

        def batch_update(self, data, value_input_option=None):
            self.calls.append(value_input_option)

    b = GoogleSheetBackend.__new__(GoogleSheetBackend)
    b.ws = WS()
    assert append_lead_row(b, {"name": "x", "phone": "+7999"}) == 2
    assert b.ws.calls == ["RAW"]


def test_lead_validation_and_project(client):
    assert client.post("/webhooks/lead/nope", json=LEAD).status_code == 404
    assert client.post("/webhooks/lead/fitness_kzn", json={"comment": "без контактов"}).status_code == 422
    assert client.post("/webhooks/lead/fitness_kzn", content="[1,2]",
                       headers={"content-type": "application/json"}).status_code == 422
    assert client.post("/webhooks/lead/fitness_kzn", content="x" * 70000,
                       headers={"content-type": "application/json"}).status_code == 413


def test_webhook_secret(client, monkeypatch):
    monkeypatch.setenv("WEBHOOK_SECRET_DENTAL", "s3cr3t")
    url = "/webhooks/lead/dental_msk"
    assert client.post(url, json=LEAD).status_code == 403
    assert client.post(url + "?secret=wrong", json=LEAD).status_code == 403
    assert client.post(url + "?secret=s3cr3t", json=LEAD).json()["status"] == "ok"
    assert client.post(url, json={**LEAD, "external_id": "x2"}, headers={"X-Webhook-Secret": "s3cr3t"}).json()["status"] == "ok"
    # секрет не попадает в комментарий
    assert client.post(url, json={**LEAD, "external_id": "x3", "secret": "s3cr3t"}).json()["status"] == "ok"


def test_sheet_failure_releases_lead(client, env, monkeypatch):
    """Если запись в таблицу упала — дубль не фиксируется, повторная доставка пройдёт."""
    import app.webhooks as wh

    def boom(*a, **kw):
        raise RuntimeError("Sheets недоступен")

    monkeypatch.setattr(wh, "append_lead_row", boom)
    r = client.post("/webhooks/lead/fitness_kzn", json=LEAD)
    assert r.status_code == 500 and r.json()["status"] == "error"
    monkeypatch.undo()
    monkeypatch.setenv("PROJECTS_FILE", str(env / "projects.yaml"))
    assert client.post("/webhooks/lead/fitness_kzn", json=LEAD).json()["status"] == "ok"


def test_dry_run_does_not_write_or_dedupe(env, monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app

    monkeypatch.setenv("MOCK_MODE", "false")
    monkeypatch.setenv("DRY_RUN", "true")
    with TestClient(app) as c:
        for _ in range(2):
            r = c.post("/webhooks/lead/fitness_kzn", json=LEAD).json()
            assert r["status"] == "dry_run" and r["telegram"] == "dry_run"
    assert not (env / "mock" / "sheets").exists()


# ---------------------------------------------------------------- Meta Lead Ads

META_EVENT = {
    "object": "page",
    "entry": [{"id": "102030405060708", "time": 1766150000, "changes": [{"field": "leadgen", "value": {
        "leadgen_id": "444555666", "page_id": "102030405060708", "form_id": "777", "created_time": 1766150000,
        "campaign_name": "Лиды | Зима", "adset_name": "LAL 3%", "ad_name": "Видео 1",
        "field_data": [
            {"name": "full_name", "values": ["Мария Петрова"]},
            {"name": "phone_number", "values": ["+79001112233"]},
            {"name": "email", "values": ["m@example.com"]},
            {"name": "какая_услуга_интересует?", "values": ["Имплантация"]},
        ],
    }}]}],
}


def test_meta_verification(client, monkeypatch):
    monkeypatch.setenv("META_VERIFY_TOKEN_DENTAL", "vt-123")
    q = {"hub.mode": "subscribe", "hub.verify_token": "vt-123", "hub.challenge": "1158201444"}
    r = client.get("/webhooks/meta/dental_msk", params=q)
    assert r.status_code == 200 and r.text == "1158201444"
    assert client.get("/webhooks/meta/dental_msk", params={**q, "hub.verify_token": "bad"}).status_code == 403
    assert client.get("/webhooks/meta/fitness_kzn", params=q).status_code == 403  # токен не настроен


def test_meta_lead_mock_and_duplicate(client, env):
    r1 = client.post("/webhooks/meta/dental_msk", json=META_EVENT)
    assert r1.status_code == 200, r1.text
    assert r1.json()["results"] == [{"project_id": "dental_msk", "status": "ok", "external_id": "meta:444555666",
                                     "row": 2, "telegram": "mock"}]
    r2 = client.post("/webhooks/meta/dental_msk", json=META_EVENT)
    assert r2.json()["results"][0]["status"] == "duplicate"

    row = leads_sheet(env, "dental_msk")[1]
    assert row[1:10] == ["Мария Петрова", "+79001112233", "Meta Lead Ads · форма 777", "facebook", "lead_ads",
                         "Лиды | Зима", "Видео 1", "LAL 3%", ""]
    assert "email: m@example.com" in row[10] and "Имплантация" in row[10]
    assert row[11] == "meta:444555666"


def test_meta_bare_test_json_in_mock(client, env):
    bare = {"id": "999", "field_data": [{"name": "full_name", "values": ["Тест"]},
                                        {"name": "phone_number", "values": ["+70000000000"]}]}
    r = client.post("/webhooks/meta/fitness_kzn", json=bare).json()
    assert r["results"][0]["status"] == "ok" and r["results"][0]["external_id"] == "meta:999"


def test_meta_signature(client, monkeypatch):
    monkeypatch.setenv("META_APP_SECRET", "appsecret")
    client.app.state.runtime.settings.meta_app_secret = "appsecret"
    body = json.dumps(META_EVENT).encode()
    sig = "sha256=" + hmac.new(b"appsecret", body, hashlib.sha256).hexdigest()
    h = {"content-type": "application/json"}
    assert client.post("/webhooks/meta/dental_msk", content=body, headers=h).status_code == 403
    assert client.post("/webhooks/meta/dental_msk", content=body,
                       headers={**h, "X-Hub-Signature-256": "sha256=00"}).status_code == 403
    r = client.post("/webhooks/meta/dental_msk", content=body, headers={**h, "X-Hub-Signature-256": sig})
    assert r.status_code == 200 and r.json()["results"][0]["status"] == "ok"


def test_meta_shared_endpoint_routes_by_page(client, env):
    r = client.post("/webhooks/meta", json=META_EVENT).json()
    assert r["results"][0]["project_id"] == "dental_msk"
    other = json.loads(json.dumps(META_EVENT).replace("102030405060708", "1"))
    assert client.post("/webhooks/meta", json=other).json()["results"][0]["status"] == "skipped"


def test_meta_real_mode_fetches_from_graph(env, monkeypatch):
    """Вне MOCK_MODE данные лида берутся из Graph API, а не из тела вебхука."""
    from fastapi.testclient import TestClient

    import app.webhooks as wh
    from app.main import app

    calls = []

    async def fake_fetch(self, leadgen_id):
        calls.append(leadgen_id)
        return {"id": leadgen_id, "created_time": "2026-12-19T10:00:00+0000",
                "field_data": [{"name": "full_name", "values": ["Из Graph"]}]}

    monkeypatch.setattr(wh.MetaClient, "fetch_lead", fake_fetch)
    monkeypatch.setenv("MOCK_MODE", "false")
    monkeypatch.setenv("META_ACCESS_TOKEN", "tok")
    written = []
    monkeypatch.setattr(wh, "append_lead_row", lambda backend, row: written.append(row) or 7)

    async def fake_open(*a, **kw):
        return object()

    async def fake_send(*a, **kw):
        return "sent"

    monkeypatch.setattr(wh, "open_sheet", fake_open)
    monkeypatch.setattr(wh, "send_message", fake_send)
    with TestClient(app) as c:
        r = c.post("/webhooks/meta/dental_msk", json=META_EVENT).json()
    assert calls == ["444555666"]
    assert r["results"][0] == {"project_id": "dental_msk", "status": "ok", "external_id": "meta:444555666",
                               "row": 7, "telegram": "sent"}
    assert written[0]["name"] == "Из Graph" and written[0]["created_at"] == "2026-12-19 13:00:00"


def test_leads_tab_must_differ_from_rnp():
    from pydantic import ValidationError

    from app.config import Project

    with pytest.raises(ValidationError):
        Project(project_id="x", name="X", sheet_tab_name="РНП", leads_sheet_tab_name="рнп")


def test_access_log_redacts_secret():
    import logging

    from app.main import RedactSecretsFilter

    rec = logging.LogRecord("uvicorn.access", 20, "", 0, '%s "%s %s"', ("1.2.3.4", "POST", "/webhooks/lead/x?secret=abc&a=1"), None)
    RedactSecretsFilter().filter(rec)
    assert "abc" not in rec.getMessage() and "secret=***" in rec.getMessage()
