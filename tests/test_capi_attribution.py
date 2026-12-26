"""Тесты сквозной аналитики (атрибуция + матчинг + ROMI) и Meta Conversions API (CAPI)."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app.attribution import (
    AttributionInput,
    build_attribution_summary,
    hash_email,
    hash_phone,
    ingest_attribution_event,
    match_conversion_to_lead,
)
from app.capi import build_capi_payload, send_capi_event
from app.config import Project, Settings
from app.main import app
from app.storage import Storage


def _storage(tmp_path) -> Storage:
    return Storage(str(tmp_path / "state.db"))


def test_pii_hashing_and_normalization():
    h1 = hash_phone("+7 (999) 123-45-67")
    h2 = hash_phone("8 999 123-45-67")
    h3 = hash_phone("79991234567")
    assert h1 is not None and len(h1) == 64
    assert h1 == h2 == h3
    assert hash_phone("") is None

    e1 = hash_email("  Client@Example.COM ")
    e2 = hash_email("client@example.com")
    assert e1 is not None and len(e1) == 64
    assert e1 == e2
    assert hash_email("   ") is None


def test_attribution_event_deduplication(tmp_path):
    st = _storage(tmp_path)
    ev = AttributionInput(
        event_id="lead:dental_msk:101",
        project_id="dental_msk",
        source="web",
        external_id="101",
        ad_id="ad_1",
        campaign_id="camp_1",
        fbclid="IwAR123",
        phone="+7 999 111-22-33",
        email="user@test.ru",
        spend=1000.0,
    )
    assert ingest_attribution_event(st, ev) is True
    assert ingest_attribution_event(st, ev) is False
    assert len(st.list_attribution_events("dental_msk")) == 1


def test_match_conversion_by_external_id_and_phone_window(tmp_path):
    st = _storage(tmp_path)
    now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)

    ingest_attribution_event(
        st,
        AttributionInput(
            event_id="wa:dental_msk:1",
            project_id="dental_msk",
            source="whatsapp",
            external_id="ext-1",
            ad_id="ad_wa",
            campaign_id="camp_wa",
            phone="+7 (999) 555-44-33",
            created_at=now - timedelta(days=5),
        ),
    )

    # Матчинг по external_id
    m1 = match_conversion_to_lead(st, "dental_msk", external_id="ext-1")
    assert m1 is not None
    assert m1["ad_id"] == "ad_wa"

    # Матчинг по phone_hash (без external_id) в окне 30 дней
    m2 = match_conversion_to_lead(st, "dental_msk", phone="89995554433", deal_time=now, window_days=30)
    assert m2 is not None
    assert m2["campaign_id"] == "camp_wa"

    # За пределами окна (например, окно 2 дня) — не матчится
    m3 = match_conversion_to_lead(st, "dental_msk", phone="89995554433", deal_time=now, window_days=2)
    assert m3 is None


def test_attribution_summary_and_romi_zero_spend(tmp_path):
    st = _storage(tmp_path)
    now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)

    # Лид с Instagram (без расхода) и лид с Web (с расходом)
    ingest_attribution_event(
        st,
        AttributionInput(
            event_id="ig:p1:1",
            project_id="p1",
            source="instagram",
            ad_id="ad_ig",
            campaign_id="camp_ig",
            phone="+79990001122",
            spend=0.0,
            created_at=now,
        ),
    )
    ingest_attribution_event(
        st,
        AttributionInput(
            event_id="web:p1:2",
            project_id="p1",
            source="web",
            external_id="lead-2",
            ad_id="ad_web",
            campaign_id="camp_web",
            phone="+79990003344",
            spend=2000.0,
            created_at=now,
        ),
    )
    st.upsert_delivery(
        event_id="web:p1:2",
        project_id="p1",
        event_name="Purchase",
        value=6000.0,
        currency="RUB",
        status="sent",
        attempts=1,
    )

    summary = build_attribution_summary(st, "p1")
    assert summary["totals"]["leads"] == 2
    assert summary["totals"]["purchases"] == 1
    assert summary["totals"]["spend"] == 2000.0
    assert summary["totals"]["revenue"] == 6000.0
    assert summary["totals"]["roas"] == 3.0
    assert summary["totals"]["romi_pct"] == 200.0

    ig_row = next(r for r in summary["by_source"] if r["key"] == "instagram")
    assert ig_row["spend"] == 0.0
    assert ig_row["romi_pct"] == 0.0

    # Несматченная CRM-покупка не должна теряться из общей выручки
    ingest_attribution_event(
        st,
        AttributionInput(
            event_id="crm:p1:99",
            project_id="p1",
            source="crm",
            phone="+79998887766",
            created_at=now,
        ),
    )
    st.upsert_delivery(
        event_id="crm:p1:99",
        project_id="p1",
        event_name="Purchase",
        value=4000.0,
        currency="RUB",
        status="sent",
        attempts=1,
    )
    summary2 = build_attribution_summary(st, "p1")
    assert summary2["totals"]["leads"] == 2
    assert summary2["totals"]["purchases"] == 2
    assert summary2["totals"]["revenue"] == 10000.0


def test_capi_disabled_by_default_and_endpoints(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_MODE", "true")
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("API_TOKEN", "")

    with TestClient(app) as c:
        r = c.post("/run/capi-sync")
        assert r.status_code == 200
        body = r.json()
        assert body["status"] == "ok"
        # По умолчанию features.capi = False во всех проектах projects.yaml
        assert set(body["result"]["skipped"].keys()) == {"dental_msk", "beauty_spb", "fitness_kzn"}
        assert body["result"]["projects"] == {}

        s = c.get("/attribution/summary")
        assert s.status_code == 200
        assert s.json()["totals"]["leads"] == 0


def test_capi_dry_run_and_mock_do_not_call_graph(tmp_path):
    st = _storage(tmp_path)
    proj = Project(
        project_id="p1",
        name="Test",
        meta_pixel_id="123456789",
        capi_access_token="tok",
        capi_test_event_code="TEST123",
        features={"capi": True, "attribution": True},
    )

    called = []

    def handler(request: httpx.Request) -> httpx.Response:
        called.append(str(request.url))
        return httpx.Response(200, json={"events_received": 1})

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            # DRY_RUN
            s_dry = Settings(mock_mode=False, dry_run=True)
            r1 = await send_capi_event(
                s_dry,
                st,
                http,
                proj,
                event_id="ev-dry-1",
                event_name="Purchase",
                value=5000,
                phone_hash=hash_phone("+79991112233"),
            )
            assert r1["status"] == "dry_run"
            assert r1["payload"]["test_event_code"] == "TEST123"
            assert r1["payload"]["data"][0]["custom_data"]["value"] == 5000.0

            # MOCK_MODE
            s_mock = Settings(mock_mode=True, dry_run=False)
            r2 = await send_capi_event(
                s_mock,
                st,
                http,
                proj,
                event_id="ev-mock-1",
                event_name="Lead",
                phone_hash=hash_phone("+79991112233"),
            )
            assert r2["status"] == "mock"

    asyncio.run(_run())
    assert called == [], "В DRY_RUN и MOCK_MODE запросы в Meta Graph API запрещены"
    assert st.get_delivery("p1", "ev-dry-1")["status"] == "dry_run"
    assert st.get_delivery("p1", "ev-mock-1")["status"] == "mock"


def test_capi_retries_and_idempotency(tmp_path):
    st = _storage(tmp_path)
    proj = Project(
        project_id="p1",
        name="Test",
        meta_pixel_id="123456789",
        capi_access_token="tok",
        capi_test_event_code="TEST999",
        features={"capi": True},
    )
    settings = Settings(mock_mode=False, dry_run=False)
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, text="rate limit")
        return httpx.Response(200, json={"events_received": 1})

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            r1 = await send_capi_event(
                settings,
                st,
                http,
                proj,
                event_id="ev-live-1",
                event_name="Purchase",
                value=12000,
                phone_hash=hash_phone("+79991112233"),
                backoff_base=0.01,
            )
            assert r1["status"] == "sent"
            assert r1["attempts"] == 2

            # Повторная отправка того же event_id со статусом sent -> duplicate без HTTP-запроса
            r2 = await send_capi_event(
                settings,
                st,
                http,
                proj,
                event_id="ev-live-1",
                event_name="Purchase",
                value=12000,
                phone_hash=hash_phone("+79991112233"),
            )
            assert r2["status"] == "duplicate"

    asyncio.run(_run())
    assert calls["n"] == 2
    assert st.get_delivery("p1", "ev-live-1")["status"] == "sent"


def test_capi_business_messaging_payload_and_ctwa_clid():
    payload = build_capi_payload(
        event_id="wa:wamid.999",
        event_name="Lead",
        event_time=1734700000,
        source="whatsapp",
        currency="KZT",
        value=0.0,
        ctwa_clid="ctwa_xyz_123",
    )
    ev = payload["data"][0]
    assert ev["action_source"] == "business_messaging"
    assert ev["messaging_channel"] == "whatsapp"
    assert ev["user_data"] == {"ctwa_clid": "ctwa_xyz_123"}


def test_capi_crm_and_manual_payloads():
    crm_payload = build_capi_payload(
        event_id="crm:lead:1",
        event_name="Lead",
        event_time=1734700000,
        source="crm",
        currency="KZT",
        value=0.0,
        phone_hash=hash_phone("+77010009988"),
    )
    crm_ev = crm_payload["data"][0]
    assert crm_ev["action_source"] == "system_generated"
    assert crm_ev["custom_data"]["event_source"] == "crm"
    assert crm_ev["custom_data"]["lead_event_source"] == "maydi CRM"

    manual_payload = build_capi_payload(
        event_id="manual:lead:1",
        event_name="Lead",
        event_time=1734700000,
        source="manual",
        currency="KZT",
        value=0.0,
        phone_hash=hash_phone("+77010009988"),
    )
    manual_ev = manual_payload["data"][0]
    assert manual_ev["action_source"] == "website"
    assert "event_source" not in manual_ev["custom_data"]


def test_wa_ig_webhook_ingests_and_updates_phone_hash(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_MODE", "true")
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("API_TOKEN", "test-api-key")

    with TestClient(app) as c:
        # Без X-API-Key -> 403
        r_unauth = c.post(
            "/webhooks/wa-ig/dental_msk",
            json={
                "event_id": "ig:mid.1",
                "source": "instagram",
                "event_type": "inbound_message",
                "platform_user_id": "ig_usr_42",
                "ad_id": "ad_777",
                "ctwa_clid": "ctwa_ig_777",
            },
        )
        assert r_unauth.status_code == 403

        # 1. Входящее сообщение из IG с рекламой, но без телефона
        r1 = c.post(
            "/webhooks/wa-ig/dental_msk",
            headers={"X-API-Key": "test-api-key"},
            json={
                "event_id": "ig:mid.1",
                "source": "instagram",
                "event_type": "inbound_message",
                "platform_user_id": "ig_usr_42",
                "ad_id": "ad_777",
                "campaign_id": "camp_777",
                "ctwa_clid": "ctwa_ig_777",
                "timestamp": "2026-12-20T10:00:00Z",
            },
        )
        assert r1.status_code == 200
        assert r1.json()["status"] == "ok"

        # Повторный ретрай того же event_id -> duplicate, число событий не растёт
        r1_dup = c.post(
            "/webhooks/wa-ig/dental_msk",
            headers={"X-API-Key": "test-api-key"},
            json={
                "event_id": "ig:mid.1",
                "source": "instagram",
                "event_type": "inbound_message",
                "platform_user_id": "ig_usr_42",
                "ad_id": "ad_777",
                "campaign_id": "camp_777",
                "ctwa_clid": "ctwa_ig_777",
                "timestamp": "2026-12-20T10:00:00Z",
            },
        )
        assert r1_dup.status_code == 200
        assert r1_dup.json()["status"] == "duplicate"
        assert len(app.state.runtime.storage.list_attribution_events("dental_msk")) == 1

        # 2. Последующее событие того же диалога уже с телефоном
        r2 = c.post(
            "/webhooks/wa-ig/dental_msk",
            headers={"X-API-Key": "test-api-key"},
            json={
                "event_id": "ig:lead.1",
                "source": "instagram",
                "event_type": "lead_captured",
                "platform_user_id": "ig_usr_42",
                "phone": "+7 (999) 888-77-66",
                "timestamp": "2026-12-20T10:05:00Z",
            },
        )
        assert r2.status_code == 200
        assert r2.json()["phone_updated"] >= 1

        # 3. Повторное событие того же диалога без телефона или с другим телефоном не перезатирает phone_hash
        r3 = c.post(
            "/webhooks/wa-ig/dental_msk",
            headers={"X-API-Key": "test-api-key"},
            json={
                "event_id": "ig:mid.2",
                "source": "instagram",
                "event_type": "inbound_message",
                "platform_user_id": "ig_usr_42",
                "phone": "+7 (999) 000-00-00",
                "timestamp": "2026-12-20T10:06:00Z",
            },
        )
        assert r3.status_code == 200
        assert r3.json()["phone_updated"] == 0

        # Проверяем, что исходное событие (с ad_id) теперь матчится по исходному телефону
        st = app.state.runtime.storage
        matched = match_conversion_to_lead(
            st,
            "dental_msk",
            phone="89998887766",
            deal_time=datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc),
        )
        assert matched is not None
        assert matched["ad_id"] == "ad_777"
        assert matched["event_id"] == "ig:mid.1"


def test_wa_ig_webhook_rejects_when_api_token_missing(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_MODE", "true")
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.delenv("API_TOKEN", raising=False)

    with TestClient(app) as c:
        r = c.post(
            "/webhooks/wa-ig/dental_msk",
            json={
                "event_id": "wa:1",
                "source": "whatsapp",
                "event_type": "inbound_message",
                "platform_user_id": "77011234567",
            },
        )
        assert r.status_code == 403
