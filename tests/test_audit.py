"""Регрессионные тесты по итогам аудита."""
from __future__ import annotations

import asyncio
import shutil
import warnings
from datetime import date, datetime, timedelta
from pathlib import Path

import httpx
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


# ---------------------------------------------------------------- CRM: mock не попадает в боевую таблицу

def test_crm_type_defaults_to_none():
    from app.config import Project

    assert Project(project_id="p", name="P").crm_type == "none"


def test_mock_crm_is_refused_outside_mock_mode():
    from app.collectors.crm import CrmError, fetch_crm_daily
    from app.config import Project, Settings

    project = Project(project_id="p", name="P", crm_type="mock")
    async def run(settings):
        async with httpx.AsyncClient() as http:
            return await fetch_crm_daily(project, date(2026, 1, 5), settings, http)

    with pytest.raises(CrmError):
        asyncio.run(run(Settings(mock_mode=False)))
    assert asyncio.run(run(Settings(mock_mode=True))).source == "mock"  # в MOCK_MODE — как раньше
    none_project = Project(project_id="p", name="P")
    async def run_none():
        async with httpx.AsyncClient() as http:
            return await fetch_crm_daily(none_project, date(2026, 1, 5), Settings(mock_mode=False), http)
    assert asyncio.run(run_none()) is None


# ---------------------------------------------------------------- РНП: снимок статусов только в свежий день

def test_status_snapshot_not_written_into_old_backfill_day(client, env):
    from app.sheets import MockSheetBackend, read_rnp_rows

    old = datetime.now().date() - timedelta(days=30)
    r = client.post(f"/run/rnp?date={old.isoformat()}&project_id=beauty_spb")
    assert r.status_code == 200, r.text
    row = r.json()["result"]["projects"]["beauty_spb"]["rows"][0]
    assert "active_campaigns" not in row["data"] and "disapproved_ads" not in row["data"]

    yesterday = datetime.now().date() - timedelta(days=1)
    r = client.post(f"/run/rnp?date={yesterday.isoformat()}&project_id=beauty_spb")
    data = r.json()["result"]["projects"]["beauty_spb"]["rows"][0]["data"]
    assert data["active_campaigns"] == 3 and data["disapproved_ads"] == 2

    rows = read_rnp_rows(MockSheetBackend(env / "mock" / "sheets" / "beauty_spb__РНП.json"))
    assert rows[old].get("active_campaigns") is None


# ---------------------------------------------------------------- вебхуки

def test_lead_error_does_not_leak_internal_details(client, env, monkeypatch):
    import app.webhooks as wh

    async def boom(*a, **kw):
        raise RuntimeError("секретная-деталь /internal/path sheet_id=XYZ")

    monkeypatch.setattr(wh, "open_sheet", boom)
    r = client.post("/webhooks/lead/fitness_kzn", json={"name": "Анна", "phone": "+79990000001"})
    assert r.status_code == 500
    assert "XYZ" not in r.text and "секретная" not in r.text
    # резерв снят — повторная доставка обработает лид
    monkeypatch.undo()
    r2 = client.post("/webhooks/lead/fitness_kzn", json={"name": "Анна", "phone": "+79990000001"})
    assert r2.json()["status"] == "ok"


def test_phone_with_8_and_plus7_is_same_lead(client):
    a = client.post("/webhooks/lead/fitness_kzn", json={"name": "Иван", "phone": "8 (900) 000-11-22"}).json()
    b = client.post("/webhooks/lead/fitness_kzn", json={"name": "Иван", "phone": "+7 900 000 11 22"}).json()
    assert a["status"] == "ok"
    assert b == {"status": "duplicate", "external_id": a["external_id"]}


def test_lead_lock_is_per_sheet_tab_not_per_project():
    from app.config import Project, Settings
    from app.webhooks import _lock_key

    real = Settings(mock_mode=False)
    a = Project(project_id="a", name="A", google_sheet_id="SHEET", leads_sheet_tab_name="Лиды")
    b = Project(project_id="b", name="B", google_sheet_id="SHEET", leads_sheet_tab_name="лиды ")
    c = Project(project_id="c", name="C", google_sheet_id="OTHER")
    assert _lock_key(real, a) == _lock_key(real, b)  # одна вкладка — одна блокировка
    assert _lock_key(real, a) != _lock_key(real, c)
    mock = Settings(mock_mode=True)
    assert _lock_key(mock, a) != _lock_key(mock, b)  # в MOCK_MODE у каждого проекта свой файл


# ---------------------------------------------------------------- SQLite

def test_storage_closes_connections(tmp_path):
    from app.storage import Storage

    with warnings.catch_warnings():
        warnings.simplefilter("error", ResourceWarning)
        s = Storage(str(tmp_path / "s.db"))
        run_id = s.start_run("rnp", "manual")
        assert run_id == 1
        assert s.claim_lead("p", "x") is True
        assert s.claim_lead("p", "x") is False
        s.release_lead("p", "x")
        assert s.claim_lead("p", "x") is True
        s.finish_run(run_id, "ok", {})
        import gc

        gc.collect()


def test_startup_warns_without_api_token_in_real_mode(env, monkeypatch, caplog):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("MOCK_MODE", "false")
    monkeypatch.setenv("DRY_RUN", "true")
    from app.main import app

    with caplog.at_level("WARNING"), TestClient(app):
        pass
    text = caplog.text
    assert "API_TOKEN не задан" in text and "META_APP_SECRET не задан" in text
