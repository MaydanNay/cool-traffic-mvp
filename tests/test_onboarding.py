"""Тесты автоматического онбординга клиента по брифу."""
from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app
from app.onboarding import slugify_project_id


def test_slugify_cyrillic_project_id():
    assert slugify_project_id("Стоматология Улыбка") == "stomatologiya-ulybka"
    assert slugify_project_id("  Салон красоты «Лайм» (СПб)  ") == "salon-krasoty-laym-spb"


def test_onboarding_mock_mode_and_idempotency(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_MODE", "true")
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("API_TOKEN", "")
    monkeypatch.setenv("ONBOARDING_WEBHOOK_SECRET", "")
    monkeypatch.setenv("TELEGRAM_FORUM_GROUP_ID", "-1001234567890")
    monkeypatch.setenv("GOOGLE_SHARE_EMAILS", "team@cooltraffic.ru,bad-email")

    with TestClient(app) as c:
        payload = {
            "brief_id": "brief-001",
            "client_name": "Стоматология Улыбка",
            "niche": "Медицина",
            "meta_ad_account_id": "act_777",
            "budget_monthly": 200000,
            "target_cpl": 950,
            "crm_type": "altegio",
            "contact_email": "owner@smile.ru",
        }
        r1 = c.post("/onboarding/brief", json=payload)
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["status"] == "mock"
        assert d1["idempotent_replay"] is False
        assert d1["project_id"] == "stomatologiya-ulybka"
        assert d1["drive_folder_id"] == "mock-folder-stomatologiya-ulybka"
        assert d1["sheet_id"] == "mock-sheet-stomatologiya-ulybka"
        assert d1["telegram_topic_id"] == "mock-topic-stomatologiya-ulybka"
        assert len(d1["tasks"]) == 5
        assert "stomatologiya-ulybka" in d1["yaml_snippet"]
        # Невалидный email не уронил онбординг
        assert any(s["status"] == "skipped_invalid" for s in d1["shared"])

        # Повторная отправка того же brief_id -> идемпотентный ответ без дубля
        r2 = c.post("/onboarding/brief", json=payload)
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["status"] == "duplicate"
        assert d2["idempotent_replay"] is True
        assert d2["sheet_id"] == d1["sheet_id"]

        runs = c.get("/onboarding/runs").json()
        assert len(runs) == 1


def test_onboarding_dry_run_mode(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_MODE", "false")
    monkeypatch.setenv("DRY_RUN", "true")
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("API_TOKEN", "")
    monkeypatch.setenv("ONBOARDING_WEBHOOK_SECRET", "")
    monkeypatch.setenv("TELEGRAM_ADMIN_CHAT_ID", "-100999")

    with TestClient(app) as c:
        payload = {
            "client_name": "Фитнес Пульс",
            "contact_email": "fit@pulse.ru",
            "crm_type": "amocrm",
        }
        r1 = c.post("/onboarding/brief", json=payload)
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["status"] == "dry_run"
        assert d1["drive_folder_id"] == "dry_run-folder-fitnes-puls"
        assert d1["sheet_id"] == "dry_run-sheet-fitnes-puls"

        # Повтор без brief_id (по email + client_name) тоже идемпотентен в том же режиме
        r2 = c.post("/onboarding/brief", json=payload)
        assert r2.json()["status"] == "duplicate"


def test_onboarding_dry_run_does_not_block_live_run(tmp_path):
    """Тестовый прогон в DRY_RUN не должен блокировать последующий реальный запуск того же brief_id."""
    import asyncio
    import httpx
    from app.config import Settings
    from app.onboarding import OnboardingBrief, run_onboarding
    from app.storage import Storage

    st = Storage(str(tmp_path / "state.db"))
    brief = OnboardingBrief(brief_id="b-live", client_name="Клиент Тест")

    async def _run():
        async with httpx.AsyncClient() as http:
            r_dry = await run_onboarding(Settings(mock_mode=False, dry_run=True), st, http, brief)
            assert r_dry["status"] == "dry_run"

            # Симулируем, что затем был реальный запуск со статусом ok
            st.save_onboarding_run(
                brief_id="b-live",
                project_id="klient-test",
                client_name="Клиент Тест",
                status="ok",
                drive_folder_id="real-folder",
                sheet_id="real-sheet",
                telegram_topic_id=None,
                tasks=[],
            )
            r_dup = await run_onboarding(Settings(mock_mode=False, dry_run=False), st, http, brief)
            assert r_dup["status"] == "duplicate"
            assert r_dup["drive_folder_id"] == "real-folder"

    asyncio.run(_run())


def test_onboarding_auth(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_MODE", "true")
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("API_TOKEN", "admin-secret")
    monkeypatch.setenv("ONBOARDING_WEBHOOK_SECRET", "tally-secret")

    with TestClient(app) as c:
        body = {"client_name": "Клиент Auth"}
        assert c.post("/onboarding/brief", json=body).status_code == 401
        assert c.post("/onboarding/brief", json=body, headers={"X-API-Key": "wrong"}).status_code == 401
        assert c.post("/onboarding/brief", json=body, headers={"X-API-Key": "admin-secret"}).status_code == 200
        assert c.post(
            "/onboarding/brief",
            json={"client_name": "Клиент Auth 2"},
            headers={"X-Onboarding-Secret": "tally-secret"},
        ).status_code == 200
        assert c.post(
            "/onboarding/brief?secret=tally-secret",
            json={"client_name": "Клиент Auth 3"},
        ).status_code == 200
