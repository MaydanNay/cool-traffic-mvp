"""Сквозные тесты MOCK_MODE + юнит-тесты логики РНП и антиспама."""
from __future__ import annotations

import shutil
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture()
def client(tmp_path, monkeypatch):
    shutil.copy(ROOT / "projects.yaml", tmp_path / "projects.yaml")
    env = {
        "MOCK_MODE": "true",
        "DRY_RUN": "false",
        "SCHEDULER_ENABLED": "false",
        "PROJECTS_FILE": str(tmp_path / "projects.yaml"),
        "STATE_DB_PATH": str(tmp_path / "state.db"),
        "MOCK_DATA_DIR": str(tmp_path / "mock"),
        "API_TOKEN": "",
        "TZ": "Europe/Moscow",
    }
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        yield c


def yesterday() -> date:
    return datetime.now(ZoneInfo("Europe/Moscow")).date() - timedelta(days=1)


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["mock_mode"] is True


def test_rnp_is_idempotent(client, tmp_path):
    r1 = client.post("/run/rnp")
    assert r1.status_code == 200, r1.text
    body1 = r1.json()
    assert body1["status"] == "ok"
    for res in body1["result"]["projects"].values():
        assert res["action"] == "inserted"

    r2 = client.post("/run/rnp")
    body2 = r2.json()
    for pid, res in body2["result"]["projects"].items():
        assert res["action"] == "updated"
        assert res["row"] == body1["result"]["projects"][pid]["row"]
        # данные предсказуемы: те же цифры
        assert res["data"]["spend"] == body1["result"]["projects"][pid]["data"]["spend"]

    # в листе ровно одна строка за вчера
    from app.sheets import MockSheetBackend, read_rnp_rows

    for f in (tmp_path / "mock" / "sheets").glob("*.json"):
        values = MockSheetBackend(f).get_values()
        dates = [row[0] for row in values[1:]]
        assert dates.count(yesterday().isoformat()) == 1
        assert len(dates) == len(set(dates)) == 15  # 14 дней истории + вчера
        assert yesterday() in read_rnp_rows(MockSheetBackend(f))

    health = client.get("/health").json()
    assert health["last_runs"]["rnp"]["status"] == "ok"


def test_alerts_not_duplicated(client):
    r1 = client.post("/run/alerts").json()
    assert r1["status"] == "ok"
    projects = r1["result"]["projects"]
    assert projects["fitness_kzn"]["detected"] == []
    assert "high_cpl" in projects["dental_msk"]["sent"]
    assert {"low_budget", "ads_disapproved", "no_leads"} <= set(projects["beauty_spb"]["sent"])

    r2 = client.post("/run/alerts").json()
    for pid, res in r2["result"]["projects"].items():
        assert res["sent"] == [], pid
        assert sorted(res["suppressed_duplicates"]) == sorted(projects[pid]["detected"])

    outbox = client.get("/outbox").json()
    assert len([m for m in outbox if m["kind"] == "alert"]) == 2  # dental + beauty, по 1 сообщению


def test_report(client):
    client.post("/run/rnp")
    r = client.post("/run/report").json()
    assert r["status"] == "ok", r
    rep = r["result"]["projects"]["dental_msk"]
    assert rep["text_source"] == "mock"
    assert rep["delivery"] == "mock"
    facts = rep["facts"]
    assert facts["period_current"]["days_with_data"] == 7
    assert facts["period_previous"]["days_with_data"] == 7
    assert facts["period_current"]["to"] == yesterday().isoformat()
    assert "1) Сводка цифр" in rep["text"]


def test_unknown_project(client):
    r = client.post("/run/alerts", params={"project_id": "nope"})
    assert r.status_code == 500
    assert r.json()["status"] == "error"


# ---------------------------------------------------------------- юнит-тесты

def test_upsert_respects_foreign_columns(tmp_path):
    """Чужие колонки (например, формулы дашборда) не затираются, даты в разных форматах распознаются."""
    from app.sheets import MockSheetBackend, upsert_rnp_row

    b = MockSheetBackend(tmp_path / "s.json")
    b.write_cells([(1, 1, "Дата"), (1, 2, "Комментарий"), (1, 3, "Расход"),
                   (2, 1, 46000), (2, 2, "=формула"), (2, 3, 10),       # serial 46000 = 2025-12-10
                   (3, 1, "11.12.2025"), (3, 2, "ручной текст"), (3, 3, 20)])
    res = upsert_rnp_row(b, {"date": "2025-12-11", "spend": 99, "leads": 3})
    assert res == {"action": "updated", "row": 3}
    res = upsert_rnp_row(b, {"date": "2025-12-12", "spend": 5})
    assert res == {"action": "inserted", "row": 4}

    rows = b.get_values()
    assert rows[1][1] == "=формула" and rows[2][1] == "ручной текст"
    assert rows[2][2] == 99  # «Расход» найден по заголовку
    assert rows[0][3] == "Показы"  # недостающие колонки дописаны справа
    assert rows[0][:3] == ["Дата", "Комментарий", "Расход"]


def test_alert_cooldown(tmp_path):
    from app.storage import Storage

    s = Storage(str(tmp_path / "x.db"))
    assert not s.alert_sent_recently("p", "high_cpl", "", 6)
    s.record_alert("p", "high_cpl", "", "warning", "txt", 6)
    assert s.alert_sent_recently("p", "high_cpl", "", 6)
    assert not s.alert_sent_recently("p", "high_cpl", "other-fp", 6)  # новый набор объявлений → шлём
    assert not s.alert_sent_recently("p", "high_cpl", "", 0)


def test_leads_extraction_no_double_count():
    from app.collectors.meta import extract_leads

    actions = [{"action_type": "lead", "value": "7"}, {"action_type": "onsite_conversion.lead_grouped", "value": "5"}]
    assert extract_leads(actions, ["lead", "onsite_conversion.lead_grouped"]) == 7
    assert extract_leads(actions, ["offsite_conversion.fb_pixel_lead"]) == 0


def test_split_text():
    from app.notifier import split_text

    text = "\n".join(["x" * 100] * 100)
    parts = split_text(text, 1000)
    assert all(len(p) <= 1000 for p in parts)
    assert "".join(parts) == text
