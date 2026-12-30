"""События из директа Instagram: ID пользователя и бизнес-аккаунта вместо телефона."""
import asyncio
import json

import httpx
import pytest

from app import capi
from app.capi_dashboard import dispatch_lead_capi_conversion
from app.config import Project, Settings
from app.storage import Storage

IGSID = "1234567890123456"


def test_igsid_is_taken_only_from_instagram_direct():
    assert capi.ig_sid_from_external_id(f"instagram:{IGSID}") == IGSID
    for other in ("instagram:some_username", "instagram:77010000000", f"whatsapp:{IGSID}", None):
        assert capi.ig_sid_from_external_id(other) is None


@pytest.mark.parametrize("external_id,account,expected", [
    (f"instagram:{IGSID}", "1784", "sent"),
    (f"instagram:{IGSID}", None, "failed"),
    ("instagram:some_username", "1784", "failed"),
])
def test_qualified_lead_from_direct_without_phone(tmp_path, external_id, account, expected):
    async def run():
        settings = Settings(state_db_path=str(tmp_path / "s.db"), meta_access_token="t", mock_mode=False, dry_run=False)
        st = Storage(settings.state_db_path)
        sent = []

        async def graph(request: httpx.Request) -> httpx.Response:
            sent.append((request.url.path, json.loads(request.content)["data"][0]))
            return httpx.Response(200, json={})

        project = Project(
            project_id="p", name="P", meta_dataset_id="common", meta_ig_dataset_id="ig_ds",
            meta_ig_account_id=account, capi_enabled=True,
        )
        lead = st.upsert_capi_lead(project_id="p", external_id=external_id, source="instagram", ad_id="ad")
        async with httpx.AsyncClient(transport=httpx.MockTransport(graph)) as http:
            res = await dispatch_lead_capi_conversion(settings, st, http, project, lead, "qualified")

        assert res["status"] == expected
        if expected != "sent":
            assert not sent
            return
        path, event = sent[0]
        assert path.endswith("/ig_ds/events")
        assert (event["event_name"], event["messaging_channel"]) == ("LeadSubmitted", "instagram")
        assert event["user_data"] == {"ig_sid": IGSID, "instagram_business_account_id": "1784"}

    asyncio.run(run())
