"""Комплексные тесты доработки связки Meta CAPI + единый дашборд."""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app import ads_report, capi, capi_dashboard, fx, main, webhooks
from app.config import Project, Settings
from app.storage import Storage


def _make_settings(tmp_path, **overrides) -> Settings:
    projects_file = tmp_path / "projects.json"
    if not projects_file.exists():
        projects_file.write_text(json.dumps([
            {
                "project_id": "p_main",
                "name": "Основной проект",
                "workspace_id": "ws_a",
                "meta_ad_account_id": "111",
                "meta_pixel_id": "999",
                "meta_dataset_id": "ds_777",
                "meta_page_id": "page_123",
                "meta_waba_id": "waba_123",
                "gross_margin_pct": 40,
                "features": {"capi": True},
            },
            {
                "project_id": "p_other",
                "name": "Чужой проект",
                "workspace_id": "ws_b",
                "meta_ad_account_id": "222",
                "meta_pixel_id": "888",
                "features": {"capi": True},
            },
        ]))
    base = dict(
        projects_file=str(projects_file),
        state_db_path=str(tmp_path / "state.db"),
        meta_access_token="secret_tok_xyz",
        scheduler_enabled=False,
        api_token="api_key_test",
        mock_mode=False,
        dry_run=False,
    )
    base.update(overrides)
    return Settings(**base)


def test_build_capi_payload_page_id_lead_submitted_and_lead_id():
    wrapped = capi.build_capi_payload(
        event_id="ev1",
        event_name="LeadSubmitted",
        event_time=1700000000,
        source="whatsapp",
        currency="KZT",
        phone_hash="abc123",
        ctwa_clid="ctwa_xyz",
        page_id="page_42",
        waba_id="waba_42",
    )
    payload = wrapped["data"][0]
    assert payload["event_name"] == "LeadSubmitted"
    assert payload["action_source"] == "business_messaging"
    assert payload["messaging_channel"] == "whatsapp"
    assert payload["user_data"]["whatsapp_business_account_id"] == "waba_42"
    assert "page_id" not in payload["user_data"]
    assert payload["user_data"]["ctwa_clid"] == "ctwa_xyz"

    # Одного page_id недостаточно без идентификатора пользователя
    with pytest.raises(ValueError):
        capi.build_capi_payload(
            event_id="ev2",
            event_name="Lead",
            event_time=1700000000,
            source="whatsapp",
            currency="KZT",
            page_id="page_42",
        )

    # system_generated с lead_id
    crm_wrapped = capi.build_capi_payload(
        event_id="ev3",
        event_name="Lead",
        event_time=1700000000,
        source="crm",
        currency="KZT",
        lead_id="987654321",
    )
    crm_payload = crm_wrapped["data"][0]
    assert crm_payload["action_source"] == "system_generated"
    assert crm_payload["user_data"]["lead_id"] == "987654321"
    assert crm_payload["custom_data"]["event_source"] == "crm"


def test_project_dataset_id_and_whatsapp_qualified_event(tmp_path):
    settings = _make_settings(tmp_path, capi_whatsapp_qualified_event="LeadSubmitted")
    proj = Project(
        project_id="p1",
        name="Test",
        meta_pixel_id="pix_1",
        meta_dataset_id="ds_99",
    )
    assert proj.capi_target_id == "ds_99"
    assert proj.whatsapp_qualified_event(settings) == "LeadSubmitted"

    proj_override = Project(
        project_id="p2",
        name="Test2",
        meta_pixel_id="pix_2",
        capi_whatsapp_qualified_event="QualifiedLead",
    )
    assert proj_override.capi_target_id == "pix_2"
    assert proj_override.whatsapp_qualified_event(settings) == "QualifiedLead"
    # Старая настройка «Lead» не должна уходить в Meta
    old = Project(project_id="p3", name="Old", capi_whatsapp_qualified_event="Lead")
    assert old.whatsapp_qualified_event(settings) == "LeadSubmitted"


def test_check_capi_permissions_no_token_leak(tmp_path):
    async def run():
        settings = _make_settings(tmp_path)
        proj = Project(
            project_id="p1",
            name="Test",
            meta_dataset_id="ds_1",
            meta_page_id="page_1",
        )

        async def handler(request: httpx.Request) -> httpx.Response:
            assert request.url.path.endswith("/me/permissions")
            return httpx.Response(200, json={
                "data": [
                    {"permission": "whatsapp_business_manage_events", "status": "granted"},
                    {"permission": "ads_read", "status": "granted"},
                ]
            })

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            res = await capi.check_capi_permissions(settings, http, proj)
        assert res["dataset_id_set"] is True
        assert res["page_id_set"] is True
        assert res["checked"] is True
        assert res["has_required_scope"] is True
        assert res["required_scope"] == "whatsapp_business_manage_events"
        assert "secret_tok_xyz" not in json.dumps(res)

    asyncio.run(run())


def test_is_already_delivered_mock_does_not_block_live(tmp_path):
    live = _make_settings(tmp_path, mock_mode=False, dry_run=False)
    mock = _make_settings(tmp_path, mock_mode=True, dry_run=False)
    dry = _make_settings(tmp_path, mock_mode=False, dry_run=True)

    assert capi.is_already_delivered("sent", live) is True
    assert capi.is_already_delivered("mock", live) is False
    assert capi.is_already_delivered("dry_run", live) is False
    assert capi.is_already_delivered("mock", mock) is True
    assert capi.is_already_delivered("dry_run", dry) is True


def test_sync_capi_crm_qualified_priority(tmp_path):
    async def run():
        settings = _make_settings(tmp_path, capi_whatsapp_qualified_event="LeadSubmitted")
        st = Storage(settings.state_db_path)
        st.record_attribution_event(
            event_id="deal:55:stage:qualified",
            project_id="p_main",
            source="crm",
            external_id="77001112233",
            phone_hash="hash_phone_1",
            raw_payload={
                "event_type": "qualified_lead",
                "ctwa_clid": "ctwa_55",
                "value": 0.0,
                "currency": "KZT",
            },
        )

        sent_events: list[dict] = []

        async def graph(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content)
            sent_events.extend(body["data"])
            assert "/ds_777/events" in str(request.url)
            return httpx.Response(200, json={"events_received": 1})

        async with httpx.AsyncClient(transport=httpx.MockTransport(graph)) as http:
            await capi.sync_capi(settings, st, http, project_id="p_main")

        assert len(sent_events) == 1
        assert sent_events[0]["event_name"] == "LeadSubmitted"
        assert sent_events[0]["action_source"] == "business_messaging"
        assert sent_events[0]["user_data"]["whatsapp_business_account_id"] == "waba_123"

    asyncio.run(run())


def test_capi_monitor_separates_sent_and_mock(tmp_path):
    settings = _make_settings(tmp_path)
    st = Storage(settings.state_db_path)
    st.upsert_delivery(event_id="e1", project_id="p_main", event_name="Lead", value=0.0, currency="KZT", status="sent", attempts=1)
    st.upsert_delivery(event_id="e2", project_id="p_main", event_name="Purchase", value=50000.0, currency="KZT", status="mock", attempts=1)
    st.upsert_delivery(event_id="e3", project_id="p_main", event_name="Purchase", value=60000.0, currency="KZT", status="dry_run", attempts=1)
    st.upsert_delivery(event_id="e4", project_id="p_main", event_name="Purchase", value=70000.0, currency="KZT", status="failed", attempts=1, last_error="Bad token")

    mon = capi_dashboard.build_capi_monitor(settings, st, project_id="p_main")
    s = mon["summary"]
    assert s["sent_count"] == 1
    assert s["success_count"] == 1
    assert s["mock_count"] == 1
    assert s["dry_run_count"] == 1
    assert s["error_count"] == 1

    only_ok = capi_dashboard.build_capi_monitor(settings, st, project_id="p_main", status="ok")
    assert [d["event_id"] for d in only_ok["deliveries"]] == ["e1"]


def test_fx_rejects_infinity_and_nan():
    assert fx.parse_manual_rates("USD=520, EUR=inf, RUB=nan, GBP=-1") == {"USD": 520.0}
    xml = """
    <rates>
      <item><title>USD</title><description>515.5</description><quant>1</quant></item>
      <item><title>EUR</title><description>inf</description><quant>1</quant></item>
      <item><title>RUB</title><description>NaN</description><quant>1</quant></item>
    </rates>
    """
    assert fx.parse_nbk_rates(xml) == {"USD": 515.5}


def test_process_lead_writes_capi_leads(tmp_path):
    async def run():
        settings = _make_settings(tmp_path, mock_mode=True, mock_data_dir=str(tmp_path / "mock"))
        st = Storage(settings.state_db_path)
        proj = Project(project_id="p_main", name="Основной", features={"leads_webhook": True})
        lead = webhooks.Lead(
            external_id="web_1",
            created_at=datetime.now(timezone.utc),
            source="web",
            name="Данияр",
            phone="+77015556677",
            region="Алматы",
            ad_id="ad_42",
            campaign_id="camp_7",
        )
        async def get_lead():
            return lead

        async with httpx.AsyncClient() as http:
            rt = SimpleNamespace(settings=settings, storage=st, http=http)
            res = await webhooks.process_lead(rt, proj, "web_1", get_lead)
        assert res["status"] in ("ok", "saved", "queued", "stored", "mock", "dry_run") or res.get("ok") is True
        rows = st.list_capi_leads(project_id="p_main")
        assert len(rows) == 1
        assert rows[0]["region"] == "Алматы"
        assert rows[0]["ad_id"] == "ad_42"
        assert rows[0]["campaign_id"] == "camp_7"

    asyncio.run(run())


def test_closed_at_roi_margin_and_region_normalization(tmp_path):
    async def run():
        settings = _make_settings(tmp_path, fx_rates_kzt="USD=500")
        st = Storage(settings.state_db_path)

        # Лид создан 20 дней назад, но оплачен сегодня — выручка должна попасть в текущий период
        old_created = (datetime.now(timezone.utc) - timedelta(days=20)).isoformat()
        today = datetime.now(settings.tz).date()
        lead = st.upsert_capi_lead(
            project_id="p_main",
            external_id="old_lead_1",
            source="whatsapp",
            crm_mode="manual",
            lead_name="Алия",
            phone="+77010009988",
            region="Almaty",
            ad_id="ad_1",
            stage="new",
            value=0.0,
            created_at=old_created,
        )
        st.update_capi_lead_stage(lead["id"], stage="won", value=200000.0)
        assert st.get_capi_lead(lead["id"])["closed_at"] is not None

        # Уникальный регион, которого нет в Meta
        st.upsert_capi_lead(
            project_id="p_main",
            external_id="reg_lead_2",
            source="whatsapp",
            crm_mode="manual",
            lead_name="Бекзат",
            phone="+77010009977",
            region="Тараз",
            ad_id="ad_1",
            stage="won",
            value=50000.0,
        )

        async def graph(request: httpx.Request) -> httpx.Response:
            url = str(request.url)
            if "/act_111?" in url:
                return httpx.Response(200, json={"currency": "USD"})
            if "breakdowns=region" in url:
                return httpx.Response(200, json={
                    "data": [{
                        "region": "Алматы",
                        "spend": "200",
                        "impressions": "1000",
                        "clicks": "50",
                        "actions": [{"action_type": "lead", "value": "5"}],
                    }]
                })
            if "/insights" in url:
                return httpx.Response(200, json={
                    "data": [{
                        "date_start": today.isoformat(),
                        "spend": "200",
                        "impressions": "1000",
                        "clicks": "50",
                        "actions": [{"action_type": "lead", "value": "5"}],
                    }]
                })
            return httpx.Response(200, json={"data": []})

        async with httpx.AsyncClient(transport=httpx.MockTransport(graph)) as http:
            dash = await capi_dashboard.build_dashboard_overview(
                settings, st, http,
                project_id="p_main",
                date_from=today - timedelta(days=3),
                date_to=today,
            )

        # Расход: 200 USD * 500 = 100 000 ₸. Выручка: 200 000 + 50 000 = 250 000 ₸.
        assert dash["totals"]["spend"] == 100000.0
        assert dash["totals"]["revenue"] == 250000.0
        assert dash["totals"]["purchases"] == 2
        # ROMI = (250 000 - 100 000) / 100 000 * 100 = 150.0%
        assert dash["totals"]["romi_pct"] == 150.0
        # ROI с маржой 40%: (250 000 * 0.4 - 100 000) / 100 000 * 100 = 0.0%
        assert dash["totals"]["roi_pct"] == 0.0

        regions = {r["region"]: r for r in dash["by_region"]}
        assert "Алматы" in regions and "Almaty" not in regions
        assert regions["Алматы"]["revenue"] == 200000.0
        assert "Тараз" in regions and regions["Тараз"]["revenue"] == 50000.0

        # Откат из won сбрасывает closed_at
        st.update_capi_lead_stage(lead["id"], stage="lost", value=0.0)
        assert st.get_capi_lead(lead["id"])["closed_at"] is None

    asyncio.run(run())


def test_leads_pagination_and_workspace_isolation(tmp_path, monkeypatch):
    projects = tmp_path / "projects.json"
    projects.write_text(json.dumps([
        {"project_id": "p_a", "name": "A", "workspace_id": "ws_a", "meta_pixel_id": "1", "features": {"capi": True}},
        {"project_id": "p_b", "name": "B", "workspace_id": "ws_b", "meta_pixel_id": "2", "features": {"capi": True}},
    ]))
    monkeypatch.setenv("PROJECTS_FILE", str(projects))
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "api.db"))
    monkeypatch.setenv("API_TOKEN", "k")
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("MOCK_MODE", "true")

    with TestClient(main.app) as client:
        # Чужой workspace не может создать заявку в p_a
        r_bad = client.post(
            "/analytics/leads?workspace_id=ws_b",
            headers={"x-api-key": "k"},
            json={"project_id": "p_a", "name": "Test"},
        )
        assert r_bad.status_code == 404

        for i in range(5):
            r = client.post(
                "/analytics/leads?workspace_id=ws_a",
                headers={"x-api-key": "k"},
                json={"project_id": "p_a", "name": f"Лид {i}", "phone": f"+7701000000{i}"},
            )
            assert r.status_code == 200, r.text

        p1 = client.get(
            "/analytics/leads?workspace_id=ws_a&limit=2&offset=0",
            headers={"x-api-key": "k"},
        ).json()
        assert p1["total"] == 5
        assert p1["count"] == 2
        assert p1["offset"] == 0
        assert p1["has_more"] is True

        p3 = client.get(
            "/analytics/leads?workspace_id=ws_a&limit=2&offset=4",
            headers={"x-api-key": "k"},
        ).json()
        assert p3["count"] == 1
        assert p3["has_more"] is False


def test_cached_creative_previews(tmp_path):
    st = Storage(tmp_path / "prev.db")
    st.upsert_creative_playbook({
        "project_id": "p_main",
        "ad_id": "ad_prev_1",
        "ad_name": "Креатив 1",
        "preview_url": "https://cdn.example/img1.jpg",
        "period_from": "2026-12-01",
        "period_to": "2026-12-14",
        "fetched_at": "2026-12-14T12:00:00+00:00",
    })
    previews = st.get_cached_creative_previews("p_main")
    assert previews == {"ad_prev_1": "https://cdn.example/img1.jpg"}


def test_ads_report_stays_cohort_and_dashboard_funnel_matches(tmp_path):
    async def run():
        settings = _make_settings(tmp_path, fx_rates_kzt="USD=500")
        st = Storage(settings.state_db_path)
        today = datetime.now(settings.tz).date()
        old_created = (datetime.now(timezone.utc) - timedelta(days=20)).isoformat(timespec="seconds")

        # Старый лид, оплаченный сегодня
        old = st.upsert_capi_lead(
            project_id="p_main",
            external_id="cohort_old_1",
            source="whatsapp",
            crm_mode="manual",
            lead_name="Старый лид",
            phone="+77019990001",
            region="Тараз",
            ad_id="ad_1",
            stage="new",
            value=0.0,
            created_at=old_created,
        )
        st.update_capi_lead_stage(old["id"], stage="won", value=120000.0)

        # Свежий лид в уникальном регионе (НЕ won), должен попасть в by_region с leads >= 1
        st.upsert_capi_lead(
            project_id="p_main",
            external_id="new_reg_lead_1",
            source="whatsapp",
            crm_mode="manual",
            lead_name="Новый лид",
            phone="+77019990002",
            region="Костанай",
            ad_id="ad_1",
            stage="in_progress",
            value=0.0,
        )

        async def graph(request: httpx.Request) -> httpx.Response:
            url = str(request.url)
            if "/act_111?" in url:
                return httpx.Response(200, json={"currency": "USD"})
            if "breakdowns=region" in url:
                return httpx.Response(200, json={
                    "data": [{
                        "region": "Алматы",
                        "spend": "100",
                        "impressions": "500",
                        "clicks": "25",
                        "actions": [{"action_type": "lead", "value": "2"}],
                    }]
                })
            if "/insights" in url:
                return httpx.Response(200, json={
                    "data": [{
                        "date_start": today.isoformat(),
                        "spend": "100",
                        "impressions": "500",
                        "clicks": "25",
                        "actions": [{"action_type": "lead", "value": "2"}],
                    }]
                })
            return httpx.Response(200, json={"data": []})

        async with httpx.AsyncClient(transport=httpx.MockTransport(graph)) as http:
            dash = await capi_dashboard.build_dashboard_overview(
                settings, st, http,
                project_id="p_main",
                date_from=today - timedelta(days=3),
                date_to=today,
            )
            ads = await ads_report.build_ads_report(
                settings, st, http,
                project_id="p_main",
                date_from=today - timedelta(days=3),
                date_to=today,
                refresh=True,
            )

        # На дашборде воронка «Продажа» совпадает с totals.purchases
        won_stage = next(s for s in dash["funnel_stages"] if s["key"] == "won")
        assert dash["totals"]["purchases"] == 1
        assert won_stage["count"] == dash["totals"]["purchases"]

        # Уникальный регион не-won лида присутствует с leads=1
        regions = {r["region"]: r for r in dash["by_region"]}
        assert regions["Костанай"]["leads"] == 1
        assert regions["Костанай"]["purchases"] == 0

        # В ads_report когорта не включает старый лид, оплаченный сегодня
        assert ads["totals"]["purchases"] == 0
        assert ads["totals"]["revenue"] == 0

    asyncio.run(run())


def test_closed_at_backfill_and_webhook_timestamp_preserved(tmp_path, monkeypatch):
    import sqlite3

    db_path = tmp_path / "bf.db"
    st = Storage(str(db_path))
    old_ts = "2026-12-01T10:00:00+00:00"
    st.upsert_capi_lead(
        project_id="p_a",
        external_id="whatsapp:old_won",
        source="whatsapp",
        crm_mode="crm",
        lead_name="Старый клиент",
        phone="+77012223344",
        stage="won",
        value=50000.0,
        created_at=old_ts,
    )
    # Имитируем старую БД, где у won-лида closed_at был NULL
    with sqlite3.connect(str(db_path)) as conn:
        conn.execute(
            "UPDATE capi_leads SET closed_at=NULL, updated_at=? WHERE external_id=?",
            (old_ts, "whatsapp:old_won"),
        )
        conn.commit()

    # Повторная инициализация Storage должна идемпотентно заполнить closed_at из updated_at/created_at
    st2 = Storage(str(db_path))
    row = st2.find_capi_lead_by_external("p_a", "whatsapp:old_won")
    assert row["closed_at"] == old_ts

    # Даже если closed_at очистить вручную и прислать новое сообщение, дата НЕ должна прыгнуть в «сегодня»
    with sqlite3.connect(str(db_path)) as conn:
        conn.execute("UPDATE capi_leads SET closed_at=NULL WHERE external_id=?", ("whatsapp:old_won",))
        conn.commit()
    updated = st2.upsert_capi_lead(
        project_id="p_a",
        external_id="whatsapp:old_won",
        source="whatsapp",
        stage="new",
    )
    assert updated["closed_at"] == old_ts

    # Вебхук purchase сохраняет closed_at из event.timestamp
    projects = tmp_path / "projects.json"
    projects.write_text(json.dumps([
        {"project_id": "p_a", "name": "A", "workspace_id": "ws_a", "meta_pixel_id": "1", "features": {"capi": True}},
    ]))
    monkeypatch.setenv("PROJECTS_FILE", str(projects))
    monkeypatch.setenv("STATE_DB_PATH", str(db_path))
    monkeypatch.setenv("API_TOKEN", "k")
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("MOCK_MODE", "true")

    sale_ts = "2026-12-26T09:15:00+00:00"
    with TestClient(main.app) as client:
        r = client.post(
            "/webhooks/wa-ig/p_a",
            headers={"x-api-key": "k"},
            json={
                "event_id": "ev_sale_ts_1",
                "source": "whatsapp",
                "event_type": "purchase",
                "platform_user_id": "ts_client",
                "phone": "+77015550099",
                "value": 75000,
                "currency": "KZT",
                "timestamp": sale_ts,
            },
        )
        assert r.status_code == 200, r.text
        lead = main.app.state.runtime.storage.find_capi_lead_by_external("p_a", "whatsapp:ts_client")
        assert lead["closed_at"] == sale_ts


def test_run_capi_sync_workspace_isolation(tmp_path, monkeypatch):
    projects = tmp_path / "projects.json"
    projects.write_text(json.dumps([
        {"project_id": "p_a", "name": "A", "workspace_id": "ws_a", "meta_pixel_id": "1", "features": {"capi": True}},
        {"project_id": "p_b", "name": "B", "workspace_id": "ws_b", "meta_pixel_id": "2", "features": {"capi": True}},
    ]))
    monkeypatch.setenv("PROJECTS_FILE", str(projects))
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "sync_iso.db"))
    monkeypatch.setenv("API_TOKEN", "k")
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("MOCK_MODE", "true")

    with TestClient(main.app) as client:
        r_bad = client.post("/run/capi-sync?project_id=p_a&workspace_id=ws_b", headers={"x-api-key": "k"})
        assert r_bad.status_code == 404

        r_ok = client.post("/run/capi-sync?project_id=p_a&workspace_id=ws_a", headers={"x-api-key": "k"})
        assert r_ok.status_code == 200, r_ok.text


def test_sync_capi_enriches_ctwa_before_event_name(tmp_path):
    async def run():
        settings = _make_settings(tmp_path, capi_whatsapp_qualified_event="LeadSubmitted")
        st = Storage(settings.state_db_path)

        # Ранний лид из WhatsApp с ctwa_clid и phone_hash
        st.record_attribution_event(
            event_id="wa:first_msg",
            project_id="p_main",
            source="whatsapp",
            external_id="whatsapp:77001112299",
            phone_hash="ph_match_99",
            raw_payload={
                "event_type": "inbound_message",
                "ctwa_clid": "ctwa_from_wa",
                "page_id": "page_wa_99",
            },
        )
        # CRM qualified_lead БЕЗ ctwa_clid — должен сматчиться по телефону и стать LeadSubmitted
        st.record_attribution_event(
            event_id="crm:qual_99",
            project_id="p_main",
            source="crm",
            external_id="amocrm:99",
            phone_hash="ph_match_99",
            raw_payload={
                "event_type": "qualified_lead",
                "event_name": "Lead",
                "phone": "+77001112299",
                "value": 0.0,
                "currency": "KZT",
            },
        )

        # Номер телефона должен совпадать по хэшу (hash_phone) для match_conversion_to_lead
        from app.attribution import hash_phone
        real_hash = hash_phone("+77001112299")
        st.update_attribution_phone_hash("p_main", "whatsapp:77001112299", real_hash)
        st._exec(
            "UPDATE attribution_events SET phone_hash=? WHERE event_id IN ('wa:first_msg', 'crm:qual_99')",
            (real_hash,),
        )

        sent_events: list[dict] = []

        async def graph(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content)
            sent_events.extend(body["data"])
            return httpx.Response(200, json={"events_received": 1})

        async with httpx.AsyncClient(transport=httpx.MockTransport(graph)) as http:
            await capi.sync_capi(settings, st, http, project_id="p_main")

        assert len(sent_events) == 1
        assert sent_events[0]["event_name"] == "LeadSubmitted"
        assert sent_events[0]["action_source"] == "business_messaging"
        assert sent_events[0]["user_data"]["ctwa_clid"] == "ctwa_from_wa"
        assert sent_events[0]["user_data"]["whatsapp_business_account_id"] == "waba_123"

    asyncio.run(run())
