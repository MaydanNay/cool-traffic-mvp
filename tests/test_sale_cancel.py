"""Отмена продажи и отправка каждого лида и покупки в Meta ровно один раз."""
from __future__ import annotations

import asyncio
import json
import threading
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from app.attribution import build_attribution_summary

LEAD = {"source": "whatsapp", "platform_user_id": "7701", "phone": "+77010001122", "ad_id": "a1", "ctwa_clid": "z"}


@pytest.fixture()
def env(tmp_path, monkeypatch):
    projects = tmp_path / "projects.json"
    projects.write_text(json.dumps([
        {"project_id": "p", "name": "P", "meta_ad_account_id": "1", "meta_pixel_id": "9", "meta_waba_id": "77", "features": {"capi": True}}
    ]))
    for key, value in {
        "PROJECTS_FILE": str(projects), "STATE_DB_PATH": str(tmp_path / "s.db"), "META_ACCESS_TOKEN": "x",
        "SCHEDULER_ENABLED": "false", "API_TOKEN": "k", "MOCK_MODE": "false", "DRY_RUN": "false",
    }.items():
        monkeypatch.setenv(key, value)

    sent: list[tuple] = []
    meta = {"status": 200, "delay": 0}

    async def graph(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(meta["delay"])
        if meta["status"] == 200:
            sent.extend((e["event_name"], e["event_id"], e["custom_data"].get("value"))
                        for e in json.loads(request.content)["data"])
        return httpx.Response(meta["status"], json={})

    with TestClient(main.app) as client:
        rt = main.app.state.runtime
        rt.http = httpx.AsyncClient(transport=httpx.MockTransport(graph))

        def post(event_type: str, event_id: str, **kw) -> dict:
            r = client.post("/webhooks/wa-ig/p", headers={"x-api-key": "k"},
                            json={**LEAD, "event_id": event_id, "event_type": event_type, **kw})
            assert r.status_code == 200, r.text
            return r.json()

        def sync():
            assert client.post("/run/capi-sync", headers={"x-api-key": "k"}).status_code == 200

        yield post, sync, sent, meta, rt.storage


def _purchases(sent):
    return [s for s in sent if s[0] == "Purchase"]


def test_purchase_reaches_meta_once(env):
    post, sync, sent, _, _ = env
    post("purchase", "deal:1:stage:won", value=150000)
    post("purchase", "deal:1:stage:won", value=120000)  # сумму исправили
    sync()
    sync()
    assert _purchases(sent) == [("Purchase", "capi:p:lead:1:won", 150000)]


def test_failed_purchase_is_retried_with_current_amount(env):
    post, sync, sent, meta, st = env
    meta["status"] = 400
    post("purchase", "deal:1:stage:won", value=150000)
    post("purchase", "deal:1:stage:won", value=120000)
    meta["status"] = 200
    sync()
    sync()
    assert _purchases(sent) == [("Purchase", "capi:p:lead:1:won", 120000)]
    assert st.get_capi_lead(1)["capi_status"] == "sent"


def test_cancelled_sale_loses_revenue_and_is_not_sent_later(env):
    post, sync, sent, meta, st = env
    meta["status"] = 400
    post("purchase", "deal:1:stage:won", value=150000)
    assert build_attribution_summary(st, "p")["totals"]["revenue"] == 150000

    assert post("sale_cancelled", "c1", stage="lost")["status"] == "cancelled"
    lead = st.get_capi_lead(1)
    assert (lead["stage"], lead["value"]) == ("lost", 0)
    assert build_attribution_summary(st, "p")["totals"]["purchases"] == 0
    meta["status"] = 200
    sync()
    assert _purchases(sent) == []

    post("purchase", "deal:1:stage:won", value=90000)  # закрыли снова
    assert (st.get_capi_lead(1)["stage"], st.get_capi_lead(1)["value"]) == ("won", 90000)
    assert build_attribution_summary(st, "p")["by_ad"][0]["revenue"] == 90000


def test_cancel_changes_nothing_without_a_sale(env):
    post, _, _, _, st = env
    assert post("sale_cancelled", "c1", stage="lost")["status"] == "unchanged"
    post("qualified_lead", "q1")
    assert post("sale_cancelled", "c2", stage="lost")["status"] == "unchanged"
    assert st.get_capi_lead(1)["stage"] == "qualified"


def test_client_is_one_lead_in_meta_once_qualified(env):
    post, sync, sent, _, st = env
    for i in range(4):
        post("inbound_message", f"m{i}")
    post("lead_captured", "l1")
    sync()
    assert sent == []
    assert len(st.list_attribution_events("p")) == 5

    post("qualified_lead", "deal:1:stage:qualified")
    post("inbound_message", "m9")
    post("qualified_lead", "deal:2:stage:qualified")  # вторая сделка того же клиента
    sync()
    sync()
    assert [s[:2] for s in sent] == [("LeadSubmitted", "capi:p:lead:1:qualified")]

    post("inbound_message", "x1", platform_user_id="7702", phone="+77010003344", ad_id=None)
    post("inbound_message", "x2", platform_user_id="7702", phone="+77010003344", ad_id="a2")
    summary = build_attribution_summary(st, "p")
    assert summary["totals"]["leads"] == 2
    assert {row["key"]: row["leads"] for row in summary["by_ad"] if row["leads"]} == {"a1": 1, "a2": 1}


def test_failed_lead_is_retried_once(env):
    post, sync, sent, meta, _ = env
    post("inbound_message", "m1")
    meta["status"] = 400
    post("qualified_lead", "q1")
    meta["status"] = 200
    sync()
    sync()
    assert [s[:2] for s in sent] == [("LeadSubmitted", "capi:p:lead:1:qualified")]


def _in_background(fn, *args, **kw):
    thread = threading.Thread(target=fn, args=args, kwargs=kw)
    thread.start()
    time.sleep(0.4)
    return thread


def test_cancel_wins_over_slow_meta(env):
    post, _, _, meta, st = env
    meta["delay"] = 1.2
    sale = _in_background(post, "purchase", "deal:1:stage:won", value=150000)
    post("sale_cancelled", "c1", stage="lost")
    sale.join()
    assert (st.get_capi_lead(1)["stage"], st.get_capi_lead(1)["value"]) == ("lost", 0)


def test_cancel_during_background_retry(env):
    post, sync, _, meta, st = env
    meta["status"] = 400
    post("purchase", "deal:1:stage:won", value=150000)
    meta.update(status=200, delay=1.2)
    retry = _in_background(sync)
    post("sale_cancelled", "c1", stage="lost")
    retry.join()
    lead = st.get_capi_lead(1)
    assert (lead["stage"], lead["value"], lead["capi_status"]) == ("lost", 0, "sent")


def test_sale_without_amount_replaces_previous_amount(env):
    post, _, _, _, st = env
    post("purchase", "deal:1:stage:won", value=150000)
    post("purchase", "deal:2:stage:won", value=0)
    assert (st.get_capi_lead(1)["stage"], st.get_capi_lead(1)["value"]) == ("won", 0)


def test_events_older_than_meta_limit_are_not_retried(env):
    post, sync, sent, meta, _ = env
    meta["status"] = 400
    old = (datetime.now(timezone.utc) - timedelta(days=8)).isoformat()
    post("qualified_lead", "q1", timestamp=old)
    meta["status"] = 200
    sync()
    assert sent == []


def test_quiz_in_all_leads_mode_sends_one_lead(env):
    post, sync, sent, _, _ = env
    post("lead_captured", "quiz:1", source="web")
    sync()
    sync()
    post("qualified_lead", "deal:1:stage:qualified", source="web")
    sync()
    assert [s[:2] for s in sent] == [("Lead", "capi:p:lead:1:qualified")]


def test_late_purchase_keeps_real_sale_date(env):
    post, _, _, _, st = env
    sold = (datetime.now(timezone.utc) - timedelta(days=3)).isoformat(timespec="seconds")
    post("purchase", "late", value=5000, timestamp=sold)
    lead = st.find_capi_lead_by_external("p", "whatsapp:7701")
    assert lead["stage"] == "won" and lead["closed_at"] == sold


def test_leads_are_found_by_russian_name_and_local_day(env):
    st = env[4]
    # 20:30 UTC = 01:30 следующего дня в Алматы
    st.upsert_capi_lead(project_id="p", external_id="n", source="whatsapp", lead_name="Айнур Сапарова",
                        created_at="2026-12-20T20:30:00+00:00")
    tz = ZoneInfo("Asia/Almaty")
    for q in ("Айнур", "айнур", "САПАРОВА"):
        assert st.count_capi_leads(project_id="p", q=q) == 1
    assert st.count_capi_leads(project_id="p", date_from="2026-12-21", date_to="2026-12-21", tz=tz) == 1
    assert st.count_capi_leads(project_id="p", date_from="2026-12-20", date_to="2026-12-20", tz=tz) == 0
    assert st.count_capi_leads(project_id="p", date_from="мусор") == 1
