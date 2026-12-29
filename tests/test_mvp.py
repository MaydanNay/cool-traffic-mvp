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
    y = yesterday().isoformat()
    r1 = client.post("/run/rnp")
    assert r1.status_code == 200, r1.text
    body1 = r1.json()
    assert body1["status"] == "ok"
    assert body1["result"]["dates"][-1] == y and len(body1["result"]["dates"]) == 3  # lookback = 3 дня
    for res in body1["result"]["projects"].values():
        actions = {r["date"]: r["action"] for r in res["rows"]}
        assert actions[y] == "inserted"  # вчера — новая строка
        assert list(actions.values()).count("updated") == 2  # два прошлых дня пересинхронизированы

    r2 = client.post("/run/rnp")
    body2 = r2.json()
    for pid, res in body2["result"]["projects"].items():
        first = {r["date"]: r for r in body1["result"]["projects"][pid]["rows"]}
        for row in res["rows"]:
            assert row["action"] == "updated"
            assert row["row"] == first[row["date"]]["row"]
            assert row["data"]["spend"] == first[row["date"]]["data"]["spend"]  # предсказуемые цифры

    # явная дата → ровно один день
    r3 = client.post("/run/rnp", params={"date": y}).json()
    assert [r["date"] for r in r3["result"]["projects"]["dental_msk"]["rows"]] == [y]

    from app.sheets import MockSheetBackend, read_rnp_rows

    for f in (tmp_path / "mock" / "sheets").glob("*.json"):
        values = MockSheetBackend(f).get_values()
        dates = [row[0] for row in values[1:]]
        assert dates.count(y) == 1
        assert len(dates) == len(set(dates)) == 15  # 14 дней истории + вчера
        assert yesterday() in read_rnp_rows(MockSheetBackend(f))

    health = client.get("/health").json()
    assert health["last_runs"]["rnp"]["status"] == "ok"
    runs = client.get("/runs").json()
    assert runs[0]["job"] == "rnp" and "data" not in runs[0]["summary"]["projects"]["dental_msk"]["rows"][0]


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
    assert r.status_code == 404


def test_projects_hide_secrets(client, monkeypatch):
    monkeypatch.setenv("ALTEGIO_PARTNER_TOKEN", "SECRET-123")
    data = client.get("/projects").json()
    assert {p["project_id"] for p in data} == {"dental_msk", "beauty_spb", "fitness_kzn"}
    assert "SECRET-123" not in str(data) and "crm_api_key" not in data[0]


def test_api_token(client, monkeypatch):
    client.app.state.runtime.settings.api_token = "t0k"
    assert client.post("/run/alerts").status_code == 401
    assert client.post("/run/alerts", headers={"X-API-Key": "t0k"}).status_code == 200
    assert client.get("/health").status_code == 200  # health и страница — без токена
    assert client.get("/").status_code == 200
    font = client.get("/assets/medeo-sans.woff2")
    assert font.status_code == 200 and font.headers["content-type"] == "font/woff2"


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


def test_crm_failure_keeps_existing_values(tmp_path):
    """Сбой CRM при пересинке не должен затирать уже записанную выручку."""
    from app.collectors.crm import CrmDaily
    from app.collectors.meta import MetaDaily
    from app.sheets import MockSheetBackend, build_rnp_row, read_rnp_rows, upsert_rnp_rows

    b = MockSheetBackend(tmp_path / "s.json")
    now = datetime(2025, 12, 2, 8)
    d = date(2025, 12, 1)
    upsert_rnp_rows(b, [build_rnp_row(d, MetaDaily(1000, 100, 10, 5), CrmDaily(3, 2, 9000, "x"), None, now)])
    upsert_rnp_rows(b, [build_rnp_row(d, MetaDaily(1100, 110, 11, 6), None, None, now)])
    row = read_rnp_rows(b)[d]
    assert row["spend"] == 1100 and row["leads"] == 6  # Meta обновилась
    assert row["revenue"] == 9000 and row["sales"] == 2  # CRM осталась прежней


def test_totals_row_not_overwritten(tmp_path):
    """Строка «Итого» с формулами под данными не затирается новой датой."""
    from app.sheets import MockSheetBackend, upsert_rnp_rows

    b = MockSheetBackend(tmp_path / "s.json")
    b.write_cells([(1, 1, "Дата"), (1, 2, "Расход"), (2, 1, "2025-12-01"), (2, 2, 10),
                   (3, 1, "Итого"), (3, 2, "=SUM(B2:B2)")])
    res = upsert_rnp_rows(b, [{"date": "2025-12-02", "spend": 20}, {"date": "2025-12-03", "spend": 30}])
    assert [r["row"] for r in res] == [4, 5]
    assert b.get_values()[2][:2] == ["Итого", "=SUM(B2:B2)"]
    # повтор — обновление тех же строк
    assert [r["action"] for r in upsert_rnp_rows(b, [{"date": "2025-12-03", "spend": 31}])] == ["updated"]


def test_alert_check_isolation(tmp_path, monkeypatch):
    """Падение insights не скрывает бан кабинета; ошибка Meta превращается в алерт."""
    import asyncio

    from app.alerts import evaluate_project
    from app.collectors.meta import MetaAccountStatus, MetaAPIError
    from app.config import Project, load_settings

    class Broken:
        async def account_status(self, acc):
            return MetaAccountStatus(account_status=2, currency="RUB")

        async def daily_insights(self, *a):
            raise MetaAPIError("Invalid OAuth access token", 190)

        async def hourly_activity(self, *a):
            raise RuntimeError("boom")

    monkeypatch.setattr("app.alerts.get_meta_client", lambda *a: Broken())
    p = Project(project_id="x", name="X", alert_rules={"max_cpl": 100})
    alerts, errors = asyncio.run(evaluate_project(p, load_settings(), None))
    assert {a.alert_type for a in alerts} == {"account_disabled", "meta_api_error"}
    assert errors and "boom" in errors[0]


def test_last_fire_time():
    from apscheduler.triggers.cron import CronTrigger

    from app.main import last_fire_time

    tz = ZoneInfo("Europe/Moscow")
    trig = CronTrigger.from_crontab("0 9 * * mon", timezone=tz)
    now = datetime(2026, 12, 23, 12, 0, tzinfo=tz)  # среда
    assert last_fire_time(trig, now) == datetime(2026, 12, 21, 9, 0, tzinfo=tz)
