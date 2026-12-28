"""Экран «Реклама»: привязка продаж к кампаниям, валюта, ошибки кабинетов."""
from __future__ import annotations

import asyncio
import json
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest

from app import ads_report, fx
from app.capi_dashboard import build_dashboard_overview
from app.config import Settings
from app.storage import Storage

SINCE, UNTIL = date(2026, 12, 1), date(2026, 12, 7)
NBK_XML = """<?xml version="1.0" encoding="utf-8"?><rates><date>07.12.2026</date>
<item><fullname>ДОЛЛАР США</fullname><title>USD</title><description>500</description><quant>1</quant></item>
<item><fullname>ВОН</fullname><title>KRW</title><description>35</description><quant>100</quant></item></rates>"""


@pytest.fixture(autouse=True)
def _clean_caches():
    ads_report._meta_cache.clear()
    fx._nbk_cache.clear()


def _env(tmp_path, *project_ids: str, **settings):
    path = tmp_path / "projects.json"
    path.write_text(json.dumps([
        {"project_id": pid, "name": pid.upper(), "meta_ad_account_id": f"act_{pid}"} for pid in project_ids
    ]))
    cfg = Settings(projects_file=str(path), meta_access_token="t", timezone="Asia/Almaty", **settings)
    return cfg, Storage(str(tmp_path / "state.db"))


def _insight(level: str) -> dict:
    row = {"spend": "20.00", "impressions": "1000", "reach": "800", "clicks": "50",
           "actions": [{"action_type": "lead", "value": "4"}]}
    ids = {"campaign_id": "c1", "campaign_name": "Кампания", "adset_id": "s1", "adset_name": "Группа",
           "ad_id": "a1", "ad_name": "Объявление"}
    return row if level == "account" else {**row, **ids}


def _meta(currency="USD", nbk_status=200, calls=None, broken=()):
    def handler(request: httpx.Request) -> httpx.Response:
        if calls is not None:
            calls.append(request.url.path)
        if request.url.host == "nationalbank.kz":
            assert request.url.params["fdate"] == "07.12.2026"
            return httpx.Response(nbk_status, text=NBK_XML)
        _, _, account, *edge = request.url.path.split("/")
        if account in broken:
            return httpx.Response(400, json={"error": {"code": 190, "message": "Токен истёк"}})
        if not edge:
            return httpx.Response(200, json={"currency": currency})
        if edge[0] == "insights":
            return httpx.Response(200, json={"data": [_insight(request.url.params["level"])]})
        objects = {
            "campaigns": [
                {"id": "c1", "name": "Кампания", "status": "ACTIVE", "effective_status": "ACTIVE"},
                {"id": "c2", "name": "Новая", "status": "ACTIVE", "effective_status": "ACTIVE", "daily_budget": "700"},
                {"id": "c3", "name": "Старая", "status": "PAUSED", "effective_status": "PAUSED"},
            ],
            "adsets": [
                {"id": "s1", "name": "Группа", "campaign_id": "c1", "status": "ACTIVE",
                 "effective_status": "ACTIVE", "daily_budget": "1000"},
                {"id": "s2", "name": "Выкл", "campaign_id": "c1", "status": "PAUSED",
                 "effective_status": "PAUSED", "daily_budget": "9900"},
            ],
            "ads": [{"id": "a1", "name": "Объявление", "campaign_id": "c1", "adset_id": "s1",
                     "status": "ACTIVE", "effective_status": "PENDING_REVIEW"}],
        }
        return httpx.Response(200, json={"data": objects[edge[0]]})

    return httpx.MockTransport(handler)


def _lead(st: Storage, pid: str, ext: str, stage="new", value=0.0, created="2026-12-03T10:00:00+00:00", **kw):
    st.upsert_capi_lead(project_id=pid, external_id=ext, source="whatsapp", crm_mode="manual", stage=stage,
                        value=value, currency="KZT", created_at=created, **kw)


def _run(settings, storage, transport, builder=ads_report.build_ads_report, **kw):
    async def go():
        async with httpx.AsyncClient(transport=transport) as http:
            return await builder(settings, storage, http, date_from=SINCE, date_to=UNTIL, **kw)

    return asyncio.run(go())


def test_sales_roll_up_from_ad_to_campaign_in_tenge(tmp_path):
    cfg, st = _env(tmp_path, "p1")
    # У заявки из WhatsApp есть только ad_id, без кампании
    _lead(st, "p1", "1", "won", 30000, ad_id="a1")
    _lead(st, "p1", "2", "qualified", ad_id="a1")
    _lead(st, "p1", "3", "won", 99000)  # пришёл сам, не из рекламы
    r = _run(cfg, st, _meta())

    t = r["totals"]
    assert t["spend"] == 10000  # 20 $ × 500
    assert (t["leads"], t["qualified"], t["purchases"], t["revenue"]) == (4, 2, 1, 30000)
    assert (t["cpl"], t["cpql"], t["cac"], t["roas"], t["avg_check"]) == (2500, 5000, 10000, 3, 30000)
    assert r["other"] == {"leads": 1, "purchases": 1, "revenue": 99000}
    assert r["rates"] == [{"currency": "USD", "rate": 500, "date": "2026-12-07", "source": "nbk"}]

    for level in ("campaigns", "adsets", "ads"):
        row = r[level][0]
        assert (row["qualified"], row["purchases"], row["revenue"], row["reach"]) == (2, 1, 30000, 800)
    assert r["ads"][0]["status"] == "PENDING_REVIEW"

    first, new = r["campaigns"]  # старая на паузе без показов не нужна
    assert (first["daily_budget"], first["budget_scope"]) == (5000, "adsets")  # только включённая группа
    assert (new["name"], new["daily_budget"], new["spend"], new["ctr"]) == ("Новая", 3500, 0, None)


def test_missing_rate_never_shows_dollars_as_tenge(tmp_path):
    cfg, st = _env(tmp_path, "p1")
    _lead(st, "p1", "1", "won", 30000, ad_id="a1")
    r = _run(cfg, st, _meta(nbk_status=503))
    assert r["totals"]["spend"] == 0 and r["totals"]["revenue"] == 0
    assert "Нет курса USD" in r["errors"][0]["error"]

    dash = _run(cfg, st, _meta(nbk_status=503), build_dashboard_overview)
    assert dash["totals"]["spend"] == 0 and "Нет курса USD" in dash["errors"][0]["error"]


def test_manual_rate_wins_and_dashboard_uses_it(tmp_path):
    cfg, st = _env(tmp_path, "p1", fx_rates_kzt="usd=520.5, мусор")
    calls: list[str] = []
    assert _run(cfg, st, _meta(calls=calls))["totals"]["spend"] == 10410
    assert _run(cfg, st, _meta(calls=calls), build_dashboard_overview)["totals"]["spend"] == 10410
    assert not any("rss" in c for c in calls)


def test_broken_account_does_not_hide_others(tmp_path):
    cfg, st = _env(tmp_path, "p1", "p2")
    _lead(st, "p2", "1", "won", 500000, ad_id="a1")
    r = _run(cfg, st, _meta("KZT", broken=("act_p2",)))
    assert r["totals"]["spend"] == 20 and r["totals"]["revenue"] == 0
    assert r["projects_count"] == 2
    assert [(e["project_id"], "Токен истёк" in e["error"]) for e in r["errors"]] == [("p2", True)]


def test_meta_cached_but_leads_fresh(tmp_path):
    cfg, st = _env(tmp_path, "p1")
    calls: list[str] = []
    _run(cfg, st, _meta("KZT", calls=calls))
    n = len(calls)
    _lead(st, "p1", "1", "won", 700, ad_id="a1")
    assert _run(cfg, st, _meta("KZT", calls=calls))["totals"]["revenue"] == 700
    assert len(calls) == n
    _run(cfg, st, _meta("KZT", calls=calls), refresh=True)
    assert len(calls) == 2 * n


def test_leads_not_capped_and_counted_in_local_days(tmp_path):
    cfg, st = _env(tmp_path, "p1")
    start = datetime(2026, 12, 2, tzinfo=timezone.utc)
    for i in range(620):
        _lead(st, "p1", str(i), ad_id="a1", created=(start + timedelta(minutes=i)).isoformat(timespec="seconds"))
    _lead(st, "p1", "local-1st", ad_id="a1", created="2026-11-30T20:00:00+00:00")  # в Алматы уже 1 декабря
    _lead(st, "p1", "local-8th", ad_id="a1", created="2026-12-07T20:00:00+00:00")  # в Алматы уже 8 декабря
    assert _run(cfg, st, _meta("KZT"))["totals"]["leads"] == 621


def test_sale_currency_survives_next_message_and_is_reported(tmp_path):
    cfg, st = _env(tmp_path, "p1")
    st.upsert_capi_lead(project_id="p1", external_id="1", stage="won", value=900, currency="RUB", ad_id="a1",
                        created_at="2026-12-03T10:00:00+00:00")
    _lead(st, "p1", "1")  # клиент написал ещё раз: сообщение без суммы
    _lead(st, "p1", "2", ad_id="deleted-ad")
    r = _run(cfg, st, _meta("KZT"))
    assert r["foreign_sales"] == [{"currency": "RUB", "purchases": 1, "revenue": 900}]
    assert r["unplaced_leads"] == 1


def test_old_rub_label_fixed_once(tmp_path):
    path = str(tmp_path / "old.db")
    st = Storage(path)
    st.upsert_capi_lead(project_id="p1", external_id="old", stage="won", value=900, currency="RUB")
    st._exec("PRAGMA user_version = 0")  # база до обновления
    st = Storage(path)
    old = st.find_capi_lead_by_external("p1", "old")
    assert (old["currency"], old["value"]) == ("KZT", 900)

    st.upsert_capi_lead(project_id="p1", external_id="new", stage="won", value=5, currency="RUB")
    assert Storage(path).find_capi_lead_by_external("p1", "new")["currency"] == "RUB"  # настоящие рубли не трогаем


def test_truncated_meta_answer_is_an_error(tmp_path):
    cfg, st = _env(tmp_path, "p1")

    def endless(request: httpx.Request) -> httpx.Response:
        if request.url.path.count("/") == 2:
            return httpx.Response(200, json={"currency": "KZT"})
        return httpx.Response(200, json={"data": [], "paging": {"next": str(request.url)}})

    r = _run(cfg, st, httpx.MockTransport(endless))
    assert "слишком много данных" in r["errors"][0]["error"]


def test_nbk_quant_and_unknown_currency():
    assert fx.parse_nbk_rates(NBK_XML) == {"USD": 500, "KRW": 0.35}
