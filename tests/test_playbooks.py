"""Тесты еженедельной выгрузки базы связок и креативов (playbooks)."""
from __future__ import annotations

import asyncio
import shutil
from datetime import date
from pathlib import Path

import httpx
import pytest
import yaml
from fastapi.testclient import TestClient

from app.collectors.meta import MetaClient, _parse_retry_after
from app.playbooks import compute_ad_metrics, export_playbooks_csv, select_top_creatives

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture()
def env(tmp_path, monkeypatch):
    shutil.copy(ROOT / "projects.yaml", tmp_path / "projects.yaml")
    # Добавим workspace_id и niche к проектам для проверки изоляции
    cfg = yaml.safe_load((tmp_path / "projects.yaml").read_text(encoding="utf-8"))
    for p in cfg["projects"]:
        if p["project_id"] == "dental_msk":
            p["workspace_id"] = "ws_alpha"
            p["niche"] = "Стоматология"
        elif p["project_id"] == "beauty_spb":
            p["workspace_id"] = "ws_beta"
            p["niche"] = "Красота"
    (tmp_path / "projects.yaml").write_text(yaml.safe_dump(cfg, allow_unicode=True), encoding="utf-8")

    values = {
        "MOCK_MODE": "true",
        "DRY_RUN": "false",
        "SCHEDULER_ENABLED": "false",
        "API_TOKEN": "",
        "PROJECTS_FILE": str(tmp_path / "projects.yaml"),
        "STATE_DB_PATH": str(tmp_path / "state.db"),
        "MOCK_DATA_DIR": str(tmp_path / "mock"),
        "TZ": "Europe/Moscow",
        "META_ACCESS_TOKEN": "",
        "WEBHOOK_SECRET_DENTAL": "",
        "META_VERIFY_TOKEN_DENTAL": "",
        "META_APP_SECRET": "",
        "META_VERIFY_TOKEN": "",
    }
    for k, v in values.items():
        monkeypatch.setenv(k, v)
    return tmp_path


def test_compute_ad_metrics_and_ranking():
    ad_high_romi = compute_ad_metrics(
        {"ad_id": "ad_1", "spend": 1000.0, "impressions": 10000, "clicks": 200, "leads": 10},
        revenue=5000.0,
    )
    assert ad_high_romi["ctr"] == 2.0
    assert ad_high_romi["cpl"] == 100.0
    assert ad_high_romi["roas"] == 5.0
    assert ad_high_romi["romi"] == 400.0

    ad_no_leads = compute_ad_metrics(
        {"ad_id": "ad_2", "spend": 0.0, "impressions": 0, "clicks": 0, "leads": 0},
        revenue=0.0,
    )
    assert ad_no_leads["ctr"] == 0.0
    assert ad_no_leads["cpl"] is None
    assert ad_no_leads["roas"] is None
    assert ad_no_leads["romi"] is None

    ad_good_cpl = compute_ad_metrics(
        {"ad_id": "ad_3", "spend": 1500.0, "impressions": 15000, "clicks": 300, "leads": 15},
        revenue=0.0,
    )
    top = select_top_creatives([ad_no_leads, ad_good_cpl, ad_high_romi], top_n=2, min_spend=500.0)
    assert [x["ad_id"] for x in top] == ["ad_1", "ad_3"]


def test_playbooks_mock_run_idempotency_and_isolation(env):
    from app.main import app

    with TestClient(app) as c:
        r1 = c.post("/run/playbooks", params={"end_date": "2026-12-20", "top_n": 2})
        assert r1.status_code == 200
        body1 = r1.json()
        assert body1["status"] == "ok"
        assert set(body1["result"]["projects"]) == {"dental_msk", "beauty_spb", "fitness_kzn"}
        assert body1["result"]["projects"]["dental_msk"]["saved"] == 2

        # Повторный прогон за ту же неделю должен быть идемпотентным (не плодить дубли)
        r2 = c.post("/run/playbooks", params={"end_date": "2026-12-20", "top_n": 2})
        assert r2.status_code == 200

        listed_all = c.get("/playbooks").json()
        assert listed_all["count"] == 6  # 3 проекта * 2 топ-объявления

        # Изоляция по project_id и workspace_id
        dental = c.get("/playbooks", params={"project_id": "dental_msk"}).json()
        assert dental["count"] == 2
        assert all(item["project_id"] == "dental_msk" for item in dental["items"])
        assert all(item["workspace_id"] == "ws_alpha" for item in dental["items"])

        ws_beta = c.get("/playbooks", params={"workspace_id": "ws_beta"}).json()
        assert ws_beta["count"] == 2
        assert all(item["project_id"] == "beauty_spb" for item in ws_beta["items"])

        # Экспорт JSON и CSV для Mimora Research
        exp_json = c.get("/playbooks/export", params={"format": "json", "project_id": "dental_msk"})
        assert exp_json.status_code == 200
        assert exp_json.json()["count"] == 2

        exp_csv = c.get("/playbooks/export", params={"format": "csv", "project_id": "dental_msk"})
        assert exp_csv.status_code == 200
        assert "text/csv" in exp_csv.headers["content-type"]
        assert "dental_msk" in exp_csv.text
        assert "Стоматология" in exp_csv.text


def test_playbooks_auth_and_missing_token_error(env, monkeypatch):
    from app.main import app

    monkeypatch.setenv("API_TOKEN", "secret-key")
    monkeypatch.setenv("MOCK_MODE", "false")

    with TestClient(app) as c:
        # Без ключа — 401
        assert c.post("/run/playbooks").status_code == 401
        assert c.get("/playbooks").status_code == 401
        assert c.get("/playbooks/export").status_code == 401

        # С ключом, но без META_ACCESS_TOKEN — ошибка в errors по проектам, статус 500
        r = c.post("/run/playbooks", headers={"X-API-Key": "secret-key"})
        assert r.status_code == 500
        res = r.json()["result"]
        assert "dental_msk" in res["errors"]
        assert "Meta access token" in res["errors"]["dental_msk"]


def test_csv_injection_neutralized():
    csv_text = export_playbooks_csv([{"project_id": "p1", "ad_id": "1", "offer": "=CMD|'/C calc'!A0"}])
    assert "'=CMD" in csv_text


def test_meta_client_pagination_and_rate_limit_headers():
    # Проверяем парсинг Retry-After и x-app-usage
    headers_retry = httpx.Headers({"Retry-After": "12"})
    assert _parse_retry_after(headers_retry) == 12

    headers_usage = httpx.Headers({"x-app-usage": '{"call_count": 96, "total_time": 10}'})
    assert _parse_retry_after(headers_usage) == 15

    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        url = str(request.url)
        if "/insights" in url:
            if calls == 1:
                return httpx.Response(429, headers={"Retry-After": "0"}, json={"error": {"code": 4, "message": "limit"}})
            if "page2=1" not in url:
                return httpx.Response(
                    200,
                    json={
                        "data": [{"ad_id": "101", "ad_name": "Ad 1", "spend": "500", "impressions": "1000", "clicks": "20", "actions": [{"action_type": "lead", "value": "5"}]}],
                        "paging": {"next": "https://graph.facebook.com/v23.0/act_1/insights?page2=1"},
                    },
                )
            return httpx.Response(
                200,
                json={"data": [{"ad_id": "102", "ad_name": "Ad 2", "spend": "300", "impressions": "500", "clicks": "10", "actions": []}]},
            )
        if "/ads" in url:
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": "101",
                            "name": "Ad 1",
                            "adset": {"id": "as1", "name": "AS1", "targeting": {"age_min": 25, "age_max": 45, "genders": [2], "geo_locations": {"countries": ["RU"]}}},
                            "campaign": {"id": "c1", "name": "Camp 1"},
                            "creative": {"id": "cr1", "title": "Оффер 1", "body": "Текст 1", "thumbnail_url": "https://img/1.jpg"},
                        }
                    ]
                },
            )
        return httpx.Response(404, json={"error": {"message": "not found"}})

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            client = MetaClient("tok", "v23.0", http)
            return await client.ad_insights_with_creatives("1", date(2026, 12, 1), date(2026, 12, 7), ["lead"])

    items = asyncio.run(_run())
    assert len(items) == 2
    assert items[0]["ad_id"] == "101"
    assert items[0]["creative_id"] == "cr1"
    assert items[0]["offer"] == "Оффер 1"
    assert items[0]["audience"] == "25-45 | Ж | RU"
    assert items[0]["leads"] == 5


def test_notion_sync_idempotent_post_then_patch(env, monkeypatch):
    from app.config import load_settings
    from app.playbooks import sync_playbooks
    from app.storage import Storage

    monkeypatch.setenv("MOCK_MODE", "false")
    monkeypatch.setenv("META_ACCESS_TOKEN", "meta-tok")
    monkeypatch.setenv("NOTION_API_TOKEN", "ntn-tok")
    monkeypatch.setenv("NOTION_PLAYBOOKS_DATABASE_ID", "db-123")

    notion_calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "graph.facebook.com" in url and "/insights" in url:
            return httpx.Response(
                200,
                json={"data": [{"ad_id": "ad_x", "ad_name": "Ad X", "spend": "1000", "impressions": "1000", "clicks": "50", "actions": [{"action_type": "lead", "value": "5"}]}]},
            )
        if "graph.facebook.com" in url and "/ads" in url:
            return httpx.Response(200, json={"data": [{"id": "ad_x", "name": "Ad X", "creative": {"id": "cr_x", "title": "Оффер"}}]})
        if "api.notion.com/v1/pages" in url:
            notion_calls.append((request.method, url))
            return httpx.Response(200, json={"id": "page-xyz"})
        return httpx.Response(404)

    settings = load_settings()
    storage = Storage(settings.state_db_path)

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            r1 = await sync_playbooks(settings, storage, http, end_date=date(2026, 12, 20), project_id="dental_msk", sync_notion=True)
            r2 = await sync_playbooks(settings, storage, http, end_date=date(2026, 12, 20), project_id="dental_msk", sync_notion=True)
            return r1, r2

    r1, r2 = asyncio.run(_run())
    assert r1["projects"]["dental_msk"]["notion_synced"] == 1
    assert r2["projects"]["dental_msk"]["notion_synced"] == 1
    assert notion_calls[0][0] == "POST"
    assert notion_calls[1][0] == "PATCH"
    assert notion_calls[1][1].endswith("/page-xyz")
