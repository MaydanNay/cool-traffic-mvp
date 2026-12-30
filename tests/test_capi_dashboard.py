"""Тесты 4-го продукта «Сквозная аналитика и Meta CAPI» (cool-traffic-mvp)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import httpx
from fastapi.testclient import TestClient

from app import capi_dashboard
from app.attribution import hash_phone
from app.config import Project, Settings
from app.main import app
from app.storage import Storage


def _setup_client(tmp_path, monkeypatch, api_key: str = "test-api-key") -> TestClient:
    monkeypatch.setenv("MOCK_MODE", "true")
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("API_TOKEN", api_key)
    return TestClient(app)


def test_wa_ig_accepts_qualified_and_purchase_with_dedup(tmp_path, monkeypatch):
    headers = {"X-API-Key": "test-api-key"}
    with _setup_client(tmp_path, monkeypatch) as client:
        now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")

        r1 = client.post(
            "/webhooks/wa-ig/dental_msk",
            headers=headers,
            json={
                "event_id": "crm:ev:1",
                "source": "whatsapp",
                "event_type": "qualified_lead",
                "platform_user_id": "77011234567",
                "phone": "+77011234567",
                "ad_id": "dental_msk_ad_top_1",
                "ctwa_clid": "ctwa_abc_1",
                "stage": "qualified",
                "timestamp": now_iso,
            },
        )
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["status"] == "ok"
        assert d1["capi"]["status"] == "mock"
        lead_id = d1["lead_id"]

        # Повторное событие на ту же стадию не должно дублировать доставку в Meta
        r2 = client.post(
            "/webhooks/wa-ig/dental_msk",
            headers=headers,
            json={
                "event_id": "crm:ev:2",
                "source": "whatsapp",
                "event_type": "qualified_lead",
                "platform_user_id": "77011234567",
                "phone": "+77011234567",
                "stage": "qualified",
                "timestamp": now_iso,
            },
        )
        assert r2.status_code == 200
        assert r2.json()["capi"]["status"] == "duplicate"

        # Переход в purchase отправляет отдельное событие Purchase
        r3 = client.post(
            "/webhooks/wa-ig/dental_msk",
            headers=headers,
            json={
                "event_id": "crm:ev:3",
                "source": "whatsapp",
                "event_type": "purchase",
                "platform_user_id": "77011234567",
                "phone": "+77011234567",
                "stage": "won",
                "value": 150000,
                "currency": "KZT",
                "timestamp": now_iso,
            },
        )
        assert r3.status_code == 200
        assert r3.json()["capi"]["status"] == "mock"

        # Проверяем дедупликацию в /analytics/capi
        mon = client.get("/analytics/capi?project_id=dental_msk", headers=headers)
        assert mon.status_code == 200
        m_data = mon.json()
        lead_events = [d for d in m_data["deliveries"] if f":lead:{lead_id}:" in d["event_id"]]
        assert len(lead_events) == 2
        assert {e["event_name"] for e in lead_events} == {"LeadSubmitted", "Purchase"}


def test_seven_day_attribution_window_enforced(tmp_path):
    st = Storage(str(tmp_path / "state.db"))
    settings = Settings(mock_mode=True, state_db_path=str(tmp_path / "state.db"), scheduler_enabled=False)
    project = Project(project_id="p_kz", name="Test KZ", currency="KZT")
    now = datetime.now(timezone.utc)

    old_lead = st.upsert_capi_lead(
        project_id="p_kz",
        external_id="old:1",
        source="whatsapp",
        phone="+77010000001",
        phone_hash=hash_phone("+77010000001"),
        ctwa_clid="ctwa_old",
        created_at=(now - timedelta(days=9)).isoformat(timespec="seconds"),
    )
    fresh_lead = st.upsert_capi_lead(
        project_id="p_kz",
        external_id="fresh:1",
        source="whatsapp",
        phone="+77010000002",
        phone_hash=hash_phone("+77010000002"),
        ctwa_clid="ctwa_fresh",
        created_at=(now - timedelta(days=3)).isoformat(timespec="seconds"),
    )

    import asyncio

    async def _run():
        async with httpx.AsyncClient() as http:
            r_old = await capi_dashboard.dispatch_lead_capi_conversion(
                settings, st, http, project, old_lead, "qualified", event_time=now
            )
            r_fresh = await capi_dashboard.dispatch_lead_capi_conversion(
                settings, st, http, project, fresh_lead, "qualified", event_time=now
            )
            return r_old, r_fresh

    r_old, r_fresh = asyncio.run(_run())
    assert r_old["status"] == "out_of_window"
    assert r_fresh["status"] == "mock"


def test_analytics_dashboard_creatives_leads_and_manual_patch(tmp_path, monkeypatch):
    headers = {"X-API-Key": "test-api-key"}
    with _setup_client(tmp_path, monkeypatch) as client:
        # Без ключа — 401
        assert client.get("/analytics/dashboard").status_code == 401

        dash = client.get("/analytics/dashboard?project_id=dental_msk", headers=headers)
        assert dash.status_code == 200
        dd = dash.json()
        assert dd["currency"] == "KZT"
        assert dd["currency_symbol"] == "₸"
        assert dd["attribution_window_days"] == 7
        assert len(dd["funnel_stages"]) == 4
        assert len(dd["by_region"]) >= 1
        assert len(dd["by_account"]) == 1

        cr = client.get("/analytics/creatives?project_id=dental_msk", headers=headers)
        assert cr.status_code == 200
        cd = cr.json()
        assert len(cd["items"]) >= 1
        assert cd["items"][0]["preview_url"].startswith("data:image/svg+xml")
        assert len(cd["items"][0]["funnel"]) == 4
        assert len(cd["daily"]) >= 1

        # Создание и ручная смена статуса заявки без CRM
        created = client.post(
            "/analytics/leads",
            headers=headers,
            json={
                "project_id": "dental_msk",
                "name": "Тест Без CRM",
                "phone": "+77019998877",
                "source": "whatsapp",
                "region": "Алматы",
                "ad_id": "dental_msk_ad_top_1",
                "stage": "new",
            },
        )
        assert created.status_code == 200
        lid = created.json()["lead"]["id"]

        patched = client.patch(
            f"/analytics/leads/{lid}",
            headers=headers,
            json={"stage": "won", "value": 95000},
        )
        assert patched.status_code == 200
        assert patched.json()["capi"]["status"] == "mock"
        assert patched.json()["lead"]["stage"] == "won"
        assert patched.json()["lead"]["value"] == 95000.0

        # Повторный PATCH с той же стадией — duplicate, не дублирует
        patched2 = client.patch(
            f"/analytics/leads/{lid}",
            headers=headers,
            json={"stage": "won", "value": 95000},
        )
        assert patched2.status_code == 200
        assert patched2.json()["capi"]["status"] == "duplicate"

        # Проверка раздела /analytics/capi и причин ошибок (из mock seed)
        mon = client.get("/analytics/capi?project_id=dental_msk", headers=headers)
        assert mon.status_code == 200
        md = mon.json()
        assert md["summary"]["error_count"] >= 1
        assert len(md["error_reasons"]) >= 1
        # Согласованность первого этапа воронки и totals.leads
        assert dd["funnel_stages"][0]["count"] >= dd["totals"]["leads"]


def test_workspace_isolation_and_stage_no_rollback(tmp_path, monkeypatch):
    headers = {"X-API-Key": "test-api-key"}
    with _setup_client(tmp_path, monkeypatch) as client:
        now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")

        # Чужой workspace не видит проекты и лиды dental_msk
        dash_other = client.get("/analytics/dashboard?workspace_id=other_tenant", headers=headers)
        assert dash_other.status_code == 200
        assert dash_other.json()["by_account"] == []
        assert dash_other.json()["totals"]["leads"] == 0

        leads_other = client.get("/analytics/leads?workspace_id=other_tenant", headers=headers)
        assert leads_other.status_code == 200
        assert leads_other.json()["items"] == []

        capi_other = client.get("/analytics/capi?workspace_id=other_tenant", headers=headers)
        assert capi_other.status_code == 200
        assert capi_other.json()["deliveries"] == []

        # Создаём лид в dental_msk и сразу переводим в purchase (won)
        r_won = client.post(
            "/webhooks/wa-ig/dental_msk",
            headers=headers,
            json={
                "event_id": "race:won:1",
                "source": "crm",
                "event_type": "purchase",
                "platform_user_id": "crm_race_1",
                "phone": "+77017776655",
                "value": 210000,
                "currency": "KZT",
                "timestamp": now_iso,
            },
        )
        assert r_won.status_code == 200
        lid = r_won.json()["lead_id"]

        # Чужой workspace не может изменять заявку dental_msk
        patch_alien = client.patch(
            f"/analytics/leads/{lid}?workspace_id=other_tenant",
            headers=headers,
            json={"stage": "lost"},
        )
        assert patch_alien.status_code == 404

        # Запоздалое событие qualified_lead НЕ откатывает стадию won назад
        r_late_q = client.post(
            "/webhooks/wa-ig/dental_msk",
            headers=headers,
            json={
                "event_id": "race:qual:1",
                "source": "crm",
                "event_type": "qualified_lead",
                "platform_user_id": "crm_race_1",
                "phone": "+77017776655",
                "timestamp": now_iso,
            },
        )
        assert r_late_q.status_code == 200

        leads_list = client.get("/analytics/leads?project_id=dental_msk", headers=headers)
        row = next(x for x in leads_list.json()["items"] if x["id"] == lid)
        assert row["stage"] == "won"


def test_capi_disabled_returns_disabled_without_error_row(tmp_path):
    st = Storage(str(tmp_path / "state.db"))
    settings = Settings(mock_mode=False, dry_run=False, state_db_path=str(tmp_path / "state.db"), scheduler_enabled=False)
    project = Project(project_id="p_off", name="Off CAPI", currency="KZT", capi_enabled=False)
    lead = st.upsert_capi_lead(
        project_id="p_off",
        external_id="off:1",
        source="whatsapp",
        phone="+77010000099",
        phone_hash=hash_phone("+77010000099"),
        ctwa_clid="ctwa_off",
    )

    import asyncio

    async def _run():
        async with httpx.AsyncClient() as http:
            return await capi_dashboard.dispatch_lead_capi_conversion(
                settings, st, http, project, lead, "qualified"
            )

    res = asyncio.run(_run())
    assert res["status"] == "disabled"
    assert st.list_deliveries("p_off") == []


def test_meta_region_breakdown_excludes_region_from_fields():
    import asyncio
    from datetime import date
    from app.collectors.meta import MetaClient

    captured: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(dict(request.url.params))
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "region": "Almaty",
                        "spend": "12.50",
                        "impressions": "1000",
                        "clicks": "40",
                        "actions": [{"action_type": "lead", "value": "3"}],
                    },
                    {
                        "region": "Astana",
                        "spend": "8.00",
                        "impressions": "600",
                        "clicks": "20",
                        "actions": [{"action_type": "lead", "value": "1"}],
                    },
                ]
            },
        )

    async def _run():
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http:
            client = MetaClient("dummy-token", "v23.0", http)
            return await client.region_breakdown(
                "3571933976357282",
                date(2026, 12, 1),
                date(2026, 12, 14),
                ["lead"],
            )

    rows = asyncio.run(_run())
    assert len(captured) == 1
    assert captured[0]["breakdowns"] == "region"
    assert "region" not in captured[0]["fields"].split(",")
    assert rows == [
        {"region": "Almaty", "spend": 12.5, "impressions": 1000, "clicks": 40, "leads": 3},
        {"region": "Astana", "spend": 8.0, "impressions": 600, "clicks": 20, "leads": 1},
    ]


