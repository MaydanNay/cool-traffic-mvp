"""Тесты PR-1: дедупликация CAPI, sale_cancelled, поля Meta BM/CRM и конвертация валют в KZT."""
from __future__ import annotations

import asyncio
import json
from datetime import date, datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app import capi, capi_dashboard, currency
from app.attribution import AttributionInput, hash_phone, ingest_attribution_event
from app.collectors.meta import MetaAccountStatus, MetaDaily
from app.config import Project, Settings
from app.main import app
from app.storage import Storage


def _write_yaml_project(tmp_path, extra: dict | None = None) -> str:
    import yaml

    cfg = {
        "project_id": "kz_clinic",
        "name": "Клиника KZ",
        "enabled": True,
        "currency": "USD",
        "meta_ad_account_id": "1234567890",
        "meta_pixel_id": "111222333",
        "meta_dataset_id": "999888777",
        "meta_page_id": "555444333",
        "capi_enabled": True,
        "attribution_enabled": True,
        "crm_type": "none",
        "features": {"capi": True, "attribution": True},
    }
    if extra:
        cfg.update(extra)
    p = tmp_path / "projects.yaml"
    p.write_text(yaml.safe_dump({"projects": [cfg]}, allow_unicode=True), encoding="utf-8")
    return str(p)


def test_build_capi_payload_bm_page_id_lead_submitted_and_crm_lead_id():
    now_ts = int(datetime.now(timezone.utc).timestamp())
    bm = capi.build_capi_payload(
        event_id="ev-bm-1",
        event_name="LeadSubmitted",
        event_time=now_ts,
        source="whatsapp",
        currency="KZT",
        phone_hash=hash_phone("+77011234567"),
        ctwa_clid="ctwa_xyz",
        page_id="555444333",
        messaging_channel="whatsapp",
    )
    ev_bm = bm["data"][0]
    assert ev_bm["event_name"] == "LeadSubmitted"
    assert ev_bm["action_source"] == "business_messaging"
    assert ev_bm["messaging_channel"] == "whatsapp"
    assert ev_bm["user_data"]["ctwa_clid"] == "ctwa_xyz"
    assert ev_bm["user_data"]["page_id"] == "555444333"

    # Один page_id без идентификатора пользователя должен отклоняться
    with pytest.raises(ValueError):
        capi.build_capi_payload(
            event_id="ev-bad",
            event_name="Lead",
            event_time=now_ts,
            source="whatsapp",
            currency="KZT",
            page_id="555444333",
        )

    crm = capi.build_capi_payload(
        event_id="ev-crm-1",
        event_name="Lead",
        event_time=now_ts,
        source="crm",
        currency="KZT",
        lead_id="9876543210",
    )
    ev_crm = crm["data"][0]
    assert ev_crm["action_source"] == "system_generated"
    assert ev_crm["user_data"]["lead_id"] == "9876543210"
    assert ev_crm["custom_data"]["event_source"] == "crm"


def test_capi_dataset_id_and_permissions_check_no_token_leak(tmp_path):
    st = Storage(str(tmp_path / "state.db"))
    settings = Settings(
        mock_mode=False,
        dry_run=False,
        meta_access_token="SECRET_TOKEN_VALUE_12345",
        meta_api_version="v23.0",
    )
    project = Project(
        project_id="p_ds",
        name="Dataset Project",
        meta_pixel_id="111",
        meta_dataset_id="999888777",
        meta_page_id="555444333",
        capi_enabled=True,
    )
    urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        urls.append(str(request.url))
        if request.url.path.endswith("/events"):
            return httpx.Response(200, json={"events_received": 1})
        if request.url.path.endswith("/me/permissions"):
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"permission": "whatsapp_business_manage_events", "status": "granted"},
                        {"permission": "ads_read", "status": "granted"},
                    ]
                },
            )
        return httpx.Response(404)

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            send_res = await capi.send_capi_event(
                settings,
                st,
                http,
                project,
                event_id="ds:1",
                event_name="LeadSubmitted",
                source="whatsapp",
                phone_hash=hash_phone("+77015556677"),
                ctwa_clid="ctwa_1",
            )
            perm_res = await capi.check_capi_permissions(settings, http, project)
            return send_res, perm_res

    send_res, perm_res = asyncio.run(_run())
    assert send_res["status"] == "sent"
    assert any("/999888777/events" in u for u in urls)
    assert perm_res["checked"] is True
    assert perm_res["has_required_scope"] is True
    assert "SECRET_TOKEN_VALUE_12345" not in json.dumps(perm_res)


def test_dedup_between_webhook_dispatch_and_sync_capi(tmp_path, monkeypatch):
    projects_file = _write_yaml_project(
        tmp_path,
        {"capi_whatsapp_qualified_event": "LeadSubmitted", "currency": "KZT"},
    )
    monkeypatch.setenv("MOCK_MODE", "false")
    monkeypatch.setenv("DRY_RUN", "false")
    monkeypatch.setenv("PROJECTS_FILE", projects_file)
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("API_TOKEN", "k-test")
    monkeypatch.setenv("META_ACCESS_TOKEN", "tok-test")

    graph_calls: list[dict] = []

    def mock_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/events"):
            graph_calls.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, json={"events_received": 1})
        return httpx.Response(404)

    headers = {"X-API-Key": "k-test"}
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with TestClient(app) as client:
        # Подменяем транспорт runtime.http на mock
        old_http = app.state.runtime.http
        app.state.runtime.http = httpx.AsyncClient(transport=httpx.MockTransport(mock_handler))
        try:
            r_q = client.post(
                "/webhooks/wa-ig/kz_clinic",
                headers=headers,
                json={
                    "event_id": "deal:d1:stage:qualified",
                    "source": "whatsapp",
                    "event_type": "qualified_lead",
                    "platform_user_id": "77019990011",
                    "phone": "+77019990011",
                    "ctwa_clid": "ctwa_dedup_1",
                    "stage": "qualified",
                    "timestamp": now_iso,
                },
            )
            assert r_q.status_code == 200
            assert r_q.json()["capi"]["status"] == "sent"

            r_p = client.post(
                "/webhooks/wa-ig/kz_clinic",
                headers=headers,
                json={
                    "event_id": "deal:d1:stage:won",
                    "source": "whatsapp",
                    "event_type": "purchase",
                    "platform_user_id": "77019990011",
                    "phone": "+77019990011",
                    "ctwa_clid": "ctwa_dedup_1",
                    "stage": "won",
                    "value": 180000,
                    "currency": "KZT",
                    "timestamp": now_iso,
                },
            )
            assert r_p.status_code == 200
            assert r_p.json()["capi"]["status"] == "sent"

            # Дополнительно проверяем старую запись без capi_event_id — sync_capi должен сматчить её по lead
            ingest_attribution_event(
                app.state.runtime.storage,
                AttributionInput(
                    event_id="legacy:d1:won",
                    project_id="kz_clinic",
                    source="whatsapp",
                    external_id="whatsapp:77019990011",
                    phone="+77019990011",
                    raw_payload={"event_type": "purchase", "value": 180000, "currency": "KZT"},
                ),
            )

            # Запуск фонового sync_capi НЕ должен отправлять ни одного повторного запроса в Meta!
            r_sync = client.post("/run/capi-sync?project_id=kz_clinic", headers=headers)
            assert r_sync.status_code == 200
            proj_res = r_sync.json()["result"]["projects"]["kz_clinic"]
            assert proj_res["sent"] == []
            assert len(proj_res["duplicate"]) >= 2

            assert len(graph_calls) == 2
            names = [c["data"][0]["event_name"] for c in graph_calls]
            assert names == ["LeadSubmitted", "Purchase"]
            assert graph_calls[0]["data"][0]["user_data"]["page_id"] == "555444333"

            # Проверка счётчиков в /analytics/capi
            mon = client.get("/analytics/capi?project_id=kz_clinic", headers=headers)
            assert mon.status_code == 200
            summary = mon.json()["summary"]
            assert summary["sent_count"] == 2
            assert summary["success_count"] == 2
            assert summary["mock_count"] == 0
            assert summary["total"] == 2
        finally:
            asyncio.run(app.state.runtime.http.aclose())
            app.state.runtime.http = old_http


def test_sale_cancelled_webhook_no_422_and_resets_revenue(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_MODE", "true")
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("API_TOKEN", "k-test")
    headers = {"X-API-Key": "k-test"}
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")

    with TestClient(app) as client:
        r_buy = client.post(
            "/webhooks/wa-ig/dental_msk",
            headers=headers,
            json={
                "event_id": "amo:sale:1",
                "source": "crm",
                "event_type": "purchase",
                "platform_user_id": "amocrm:55",
                "phone": "+77015551100",
                "stage": "won",
                "value": 250000,
                "currency": "KZT",
                "timestamp": now_iso,
            },
        )
        assert r_buy.status_code == 200
        lid = r_buy.json()["lead_id"]

        r_cancel = client.post(
            "/webhooks/wa-ig/dental_msk",
            headers=headers,
            json={
                "event_id": "amo:cancel:1",
                "source": "crm",
                "event_type": "sale_cancelled",
                "platform_user_id": "amocrm:55",
                "phone": "+77015551100",
                "stage": "lost",
                "timestamp": now_iso,
            },
        )
        assert r_cancel.status_code == 200
        assert r_cancel.json()["cancelled"] is True
        assert r_cancel.json()["lead_id"] == lid
        assert r_cancel.json()["capi"] is None

        leads = client.get("/analytics/leads?project_id=dental_msk", headers=headers).json()["items"]
        row = next(x for x in leads if x["id"] == lid)
        assert row["stage"] == "lost"
        assert row["value"] == 0.0

        # В /analytics/capi mock-записи НЕ попадают в success_count
        mon = client.get("/analytics/capi?project_id=dental_msk", headers=headers).json()
        assert mon["summary"]["mock_count"] >= 1
        assert mon["summary"]["sent_count"] == 0
        assert mon["summary"]["success_count"] == 0
        mon_ok = client.get("/analytics/capi?project_id=dental_msk&status=ok", headers=headers).json()
        assert mon_ok["deliveries"] == []


def test_currency_conversion_usd_rub_and_missing_rate_fail_closed(tmp_path, monkeypatch):
    currency.clear_currency_caches()
    st = Storage(str(tmp_path / "state.db"))

    class _FakeMeta:
        def __init__(self, acc_currency: str, daily_spend: float):
            self.acc_currency = acc_currency
            self.daily_spend = daily_spend

        async def account_status(self, _account_id: str) -> MetaAccountStatus:
            return MetaAccountStatus(account_name="Fake", currency=self.acc_currency)

        async def daily_range(self, _account_id: str, since: date, until: date, _lt):
            return {since: MetaDaily(spend=self.daily_spend, impressions=1000, clicks=50, leads=10)}

        async def region_breakdown(self, _account_id: str, _s: date, _u: date, _lt):
            return [{"region": "Almaty", "spend": self.daily_spend, "impressions": 1000, "clicks": 50, "leads": 10}]

        async def ad_insights_with_creatives(self, _account_id: str, _s: date, _u: date, _lt):
            return [
                {
                    "ad_id": "ad_1",
                    "ad_name": "Ad 1",
                    "spend": self.daily_spend,
                    "impressions": 1000,
                    "clicks": 50,
                    "leads": 10,
                }
            ]

    proj_usd = Project(project_id="p_usd", name="USD Acc", currency="USD", meta_ad_account_id="101")
    proj_rub = Project(project_id="p_rub", name="RUB Acc", currency="RUB", meta_ad_account_id="202")

    st.upsert_capi_lead(
        project_id="p_usd",
        external_id="wa:1",
        source="whatsapp",
        ad_id="ad_1",
        stage="won",
        value=150000.0,
        currency="KZT",
        created_at="2026-12-20T10:00:00+00:00",
    )

    async def _run_case(project: Project, settings: Settings, acc_cur: str, spend: float):
        currency.clear_currency_caches()
        fake = _FakeMeta(acc_cur, spend)
        monkeypatch.setattr(capi_dashboard, "get_meta_client", lambda *_: fake)
        monkeypatch.setattr(capi_dashboard, "select_projects_for_workspace", lambda *_, **__: [project])
        async with httpx.AsyncClient() as http:
            dash = await capi_dashboard.build_dashboard_overview(
                settings, st, http, project_id=project.project_id,
                date_from=date(2026, 12, 18), date_to=date(2026, 12, 22),
            )
            cr = await capi_dashboard.build_creatives_analytics(
                settings, st, http, project_id=project.project_id,
                date_from=date(2026, 12, 18), date_to=date(2026, 12, 22),
            )
            return dash, cr

    # 1. USD -> KZT по курсу 500
    s_usd = Settings(mock_mode=False, usd_to_kzt=500.0)
    dash_usd, cr_usd = asyncio.run(_run_case(proj_usd, s_usd, "USD", 100.0))
    assert dash_usd["errors"] == []
    assert dash_usd["totals"]["spend"] == 50000.0
    assert dash_usd["totals"]["cpl"] == 5000.0
    assert dash_usd["totals"]["romi_pct"] == 200.0
    assert dash_usd["by_account"][0]["source_currency"] == "USD"
    assert dash_usd["by_account"][0]["fx_rate_to_kzt"] == 500.0
    assert dash_usd["by_account"][0]["currency_converted"] is True
    assert dash_usd["by_region"][0]["spend"] == 50000.0
    assert cr_usd["items"][0]["spend"] == 50000.0

    # 2. RUB -> KZT по курсу 5.0
    s_rub = Settings(mock_mode=False, rub_to_kzt=5.0)
    dash_rub, _ = asyncio.run(_run_case(proj_rub, s_rub, "RUB", 1000.0))
    assert dash_rub["errors"] == []
    assert dash_rub["totals"]["spend"] == 5000.0
    assert dash_rub["by_account"][0]["source_currency"] == "RUB"

    # 3. USD без курса -> fail-closed (не смешивает 100 USD как 100 KZT)
    s_missing = Settings(mock_mode=False)
    dash_miss, cr_miss = asyncio.run(_run_case(proj_usd, s_missing, "USD", 100.0))
    assert len(dash_miss["errors"]) == 1
    assert "USD -> KZT" in dash_miss["errors"][0]["error"]
    assert dash_miss["totals"]["spend"] == 0.0
    assert dash_miss["by_account"][0]["currency_converted"] is False
    assert cr_miss["items"][0]["currency_converted"] is False
    assert dash_miss["has_unconverted_currency"] is True


def test_dry_run_and_mock_do_not_block_live_send_and_sent_blocks_dup(tmp_path):
    st = Storage(str(tmp_path / "state.db"))
    project = Project(
        project_id="p_mode",
        name="Mode Transition",
        meta_pixel_id="123",
        capi_access_token="tok",
        capi_enabled=True,
    )
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"events_received": 1})

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            # Сначала dry_run
            r_dry = await capi.send_capi_event(
                Settings(mock_mode=False, dry_run=True),
                st, http, project,
                event_id="ev:mode:1", event_name="Lead", phone_hash=hash_phone("+77010001122"),
            )
            # Затем mock
            r_mock_dup = await capi.send_capi_event(
                Settings(mock_mode=True, dry_run=False),
                st, http, project,
                event_id="ev:mode:1", event_name="Lead", phone_hash=hash_phone("+77010001122"),
            )
            # Переход в боевой режим: dry_run/mock НЕ должны блокировать реальную отправку
            r_live = await capi.send_capi_event(
                Settings(mock_mode=False, dry_run=False),
                st, http, project,
                event_id="ev:mode:1", event_name="Lead", phone_hash=hash_phone("+77010001122"),
            )
            # Повторная боевая отправка должна вернуться как duplicate
            r_live_dup = await capi.send_capi_event(
                Settings(mock_mode=False, dry_run=False),
                st, http, project,
                event_id="ev:mode:1", event_name="Lead", phone_hash=hash_phone("+77010001122"),
            )
            return r_dry, r_mock_dup, r_live, r_live_dup

    r_dry, r_mock, r_live, r_live_dup = asyncio.run(_run())
    assert r_dry["status"] == "dry_run"
    assert r_mock["status"] == "mock"
    assert r_live["status"] == "sent"
    assert r_live_dup["status"] == "duplicate"
    assert len(calls) == 1


def test_sync_capi_skips_out_of_window_cancelled_and_uses_whatsapp_for_crm_ctwa(tmp_path, monkeypatch):
    projects_file = _write_yaml_project(
        tmp_path,
        {"capi_whatsapp_qualified_event": "LeadSubmitted", "currency": "KZT"},
    )
    monkeypatch.setenv("MOCK_MODE", "false")
    monkeypatch.setenv("DRY_RUN", "false")
    monkeypatch.setenv("PROJECTS_FILE", projects_file)
    monkeypatch.setenv("STATE_DB_PATH", str(tmp_path / "state.db"))
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("API_TOKEN", "k-test")
    monkeypatch.setenv("META_ACCESS_TOKEN", "tok-test")

    st = Storage(str(tmp_path / "state.db"))
    settings = Settings(
        mock_mode=False,
        dry_run=False,
        projects_file=projects_file,
        state_db_path=str(tmp_path / "state.db"),
        meta_access_token="tok-test",
        scheduler_enabled=False,
    )
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")

    # 1. Лид out_of_window — sync_capi обязан пропустить
    l_old = st.upsert_capi_lead(
        project_id="kz_clinic",
        external_id="whatsapp:old",
        source="whatsapp",
        phone="+77011110001",
        phone_hash=hash_phone("+77011110001"),
        ctwa_clid="ctwa_old",
        stage="won",
        capi_status="out_of_window",
        created_at=now_iso,
    )
    ingest_attribution_event(
        st,
        AttributionInput(
            event_id="ev:old:won",
            project_id="kz_clinic",
            source="whatsapp",
            external_id="whatsapp:old",
            phone="+77011110001",
            raw_payload={"event_type": "purchase", "capi_lead_id": l_old["id"], "value": 50000},
        ),
    )

    # 2. Отменённая продажа (stage='lost') — sync_capi обязан пропустить даже если была failed-доставка
    l_cancel = st.upsert_capi_lead(
        project_id="kz_clinic",
        external_id="crm:cancelled",
        source="crm",
        phone="+77011110002",
        phone_hash=hash_phone("+77011110002"),
        stage="lost",
        capi_status="failed",
        created_at=now_iso,
    )
    ingest_attribution_event(
        st,
        AttributionInput(
            event_id="ev:cancel:won",
            project_id="kz_clinic",
            source="crm",
            external_id="crm:cancelled",
            phone="+77011110002",
            raw_payload={"event_type": "purchase", "capi_lead_id": l_cancel["id"], "value": 90000},
        ),
    )

    # 3. CRM-лид с ctwa_clid -> business_messaging + whatsapp + LeadSubmitted
    l_crm_wa = st.upsert_capi_lead(
        project_id="kz_clinic",
        external_id="crm:wa1",
        source="crm",
        phone="+77011110003",
        phone_hash=hash_phone("+77011110003"),
        ctwa_clid="ctwa_crm_wa",
        stage="qualified",
        created_at=now_iso,
    )
    ingest_attribution_event(
        st,
        AttributionInput(
            event_id="ev:crm:wa1:qual",
            project_id="kz_clinic",
            source="crm",
            external_id="crm:wa1",
            phone="+77011110003",
            raw_payload={
                "event_type": "qualified_lead",
                "capi_lead_id": l_crm_wa["id"],
                "ctwa_clid": "ctwa_crm_wa",
            },
        ),
    )

    sent_payloads: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent_payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"events_received": 1})

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            return await capi.sync_capi(settings, st, http, "kz_clinic")

    asyncio.run(_run())
    assert len(sent_payloads) == 1
    ev = sent_payloads[0]["data"][0]
    assert ev["event_name"] == "LeadSubmitted"
    assert ev["action_source"] == "business_messaging"
    assert ev["messaging_channel"] == "whatsapp"
    assert ev["user_data"]["ctwa_clid"] == "ctwa_crm_wa"


def test_currency_rejects_infinity_and_nan():
    proj = Project(project_id="p_bad_fx", name="Bad FX", currency="USD")
    s_inf = Settings(mock_mode=False, currency_rates_json='{"USD": Infinity, "EUR": NaN}')

    async def _run():
        async with httpx.AsyncClient() as http:
            r_usd = await currency.resolve_rate_to_kzt("USD", proj, s_inf, http)
            r_eur = await currency.resolve_rate_to_kzt("EUR", proj, s_inf, http)
            return r_usd, r_eur

    r_usd, r_eur = asyncio.run(_run())
    assert r_usd.converted is False and r_usd.rate is None
    assert r_eur.converted is False and r_eur.rate is None
