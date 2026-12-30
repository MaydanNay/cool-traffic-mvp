"""Повторное обращение по рекламе, счётчики журнала и требования к событиям WhatsApp."""
import asyncio
from datetime import datetime, timedelta, timezone

import httpx

from app import capi
from app.capi_dashboard import build_capi_monitor, is_within_attribution_window
from app.config import Project, Settings
from app.storage import Storage


def _ago(days: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="seconds")


def _lead(st: Storage, **kw):
    return st.upsert_capi_lead(project_id="p", external_id="77010000000", **kw)


def test_new_ad_click_reopens_attribution_window(tmp_path):
    st = Storage(str(tmp_path / "s.db"))
    first = _lead(st, ad_id="old_ad", ctwa_clid="old", created_at=_ago(30))
    st.update_capi_lead_stage(first["id"], capi_status="out_of_window", capi_error="окно")

    again = _lead(st, ad_id="new_ad", ctwa_clid="new", created_at=first["created_at"], ad_click_at=_ago(1))

    assert again["created_at"] == first["created_at"]
    assert (again["capi_status"], again["capi_error"]) == ("not_sent", None)
    assert is_within_attribution_window(again["attributed_at"])


def test_message_without_new_ad_and_crm_event_do_not_move_window(tmp_path):
    st = Storage(str(tmp_path / "s.db"))
    _lead(st, ad_id="ad", ctwa_clid="clid", created_at=_ago(30))

    assert _lead(st, ad_click_at=_ago(1))["attributed_at"] is None
    crm = _lead(st, source="crm", ad_id="first_deal_ad", ctwa_clid="first_deal_clid")
    assert (crm["ad_id"], crm["ctwa_clid"], crm["attributed_at"]) == ("ad", "clid", None)


def test_monitor_counts_the_whole_journal(tmp_path):
    settings = Settings(state_db_path=str(tmp_path / "s.db"), projects_file=str(tmp_path / "none.json"))
    (tmp_path / "none.json").write_text('[{"project_id": "p", "name": "P"}]')
    st = Storage(settings.state_db_path)
    for i in range(250):
        st.upsert_delivery(
            event_id=f"e{i}", project_id="p", event_name="Purchase", value=1, currency="KZT",
            status="failed" if i % 5 == 0 else "sent", attempts=1,
        )

    result = build_capi_monitor(settings, st, project_id="p")

    assert len(result["deliveries"]) == 200
    summary = result["summary"]
    assert (summary["total"], summary["purchases_sent"], summary["sent_count"], summary["error_count"]) == (250, 250, 200, 50)


def test_whatsapp_event_needs_business_account_id(tmp_path):
    async def run():
        settings = Settings(state_db_path=str(tmp_path / "s.db"), meta_access_token="t", mock_mode=False, dry_run=False)
        st = Storage(settings.state_db_path)
        calls = []

        async def graph(request: httpx.Request) -> httpx.Response:
            calls.append(request)
            return httpx.Response(200, json={})

        project = Project(project_id="p", name="P", meta_dataset_id="ds", capi_enabled=True)
        async with httpx.AsyncClient(transport=httpx.MockTransport(graph)) as http:
            res = await capi.send_capi_event(
                settings, st, http, project,
                event_id="e", event_name="LeadSubmitted", source="whatsapp", ctwa_clid="c",
            )
        assert res["status"] == "failed" and "meta_waba_id" in res["error"]
        assert not calls

    asyncio.run(run())
