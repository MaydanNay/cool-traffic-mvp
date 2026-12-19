"""features: включение/выключение модулей на уровне проекта."""
from __future__ import annotations

import shutil
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
ALL = {"rnp": True, "alerts": True, "weekly_report": True, "leads_webhook": True}
PIDS = {"dental_msk", "beauty_spb", "fitness_kzn"}


@pytest.fixture()
def env(tmp_path, monkeypatch):
    shutil.copy(ROOT / "projects.yaml", tmp_path / "projects.yaml")
    values = {
        "MOCK_MODE": "true", "DRY_RUN": "false", "SCHEDULER_ENABLED": "false", "API_TOKEN": "",
        "PROJECTS_FILE": str(tmp_path / "projects.yaml"), "STATE_DB_PATH": str(tmp_path / "state.db"),
        "MOCK_DATA_DIR": str(tmp_path / "mock"), "TZ": "Europe/Moscow",
        "WEBHOOK_SECRET_DENTAL": "", "META_VERIFY_TOKEN_DENTAL": "", "META_APP_SECRET": "", "META_VERIFY_TOKEN": "",
    }
    for k, v in values.items():
        monkeypatch.setenv(k, v)
    return tmp_path


def set_features(tmp_path, features: dict[str, dict | None]):
    """features: {project_id: dict | None}; None — убрать блок features совсем."""
    path = tmp_path / "projects.yaml"
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    for p in data["projects"]:
        if p["project_id"] in features:
            if features[p["project_id"]] is None:
                p.pop("features", None)
            else:
                p["features"] = features[p["project_id"]]
    path.write_text(yaml.safe_dump(data, allow_unicode=True), encoding="utf-8")


@pytest.fixture()
def client(env):
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        yield c


def sheet_file(tmp_path, project_id, tab):
    return tmp_path / "mock" / "sheets" / f"{project_id}__{tab}.json"


# ---------------------------------------------------------------- обратная совместимость

def test_project_model_defaults_all_enabled():
    from app.config import Project

    assert Project(project_id="x", name="X").features.model_dump() == ALL
    assert Project(project_id="x", name="X", features=None).features.model_dump() == ALL  # «features:» пустой
    assert Project(project_id="x", name="X", features={"alerts": False}).features.enabled_list() == [
        "rnp", "weekly_report", "leads_webhook"]


def test_no_features_block_behaves_as_before(env):
    """Без блока features у всех проектов: все модули работают, ничего не пропущено."""
    from fastapi.testclient import TestClient

    from app.main import app

    set_features(env, {pid: None for pid in PIDS})
    with TestClient(app) as c:
        rnp = c.post("/run/rnp").json()
        assert rnp["status"] == "ok" and set(rnp["result"]["projects"]) == PIDS and rnp["result"]["skipped"] == {}
        alerts = c.post("/run/alerts").json()
        assert set(alerts["result"]["projects"]) == PIDS and alerts["result"]["skipped"] == {}
        report = c.post("/run/report").json()
        assert set(report["result"]["projects"]) == PIDS and report["result"]["skipped"] == {}
        lead = c.post("/webhooks/lead/fitness_kzn", json={"name": "A", "phone": "1"}).json()
        assert lead["status"] == "ok"
        assert all(p["features"] == ALL for p in c.get("/projects").json())
        assert c.get("/health").json()["projects"]["enabled_by_feature"] == {f: 3 for f in ALL}


def test_typo_in_features_fails_loudly(env):
    from pydantic import ValidationError

    from app.config import load_projects, load_settings

    set_features(env, {"dental_msk": {"weekly_reports": False}})  # опечатка: лишняя «s»
    with pytest.raises(ValidationError, match="weekly_reports"):
        load_projects(load_settings())


# ---------------------------------------------------------------- выключение модулей

def test_disabled_rnp_skips_only_that_project(env, client):
    set_features(env, {"fitness_kzn": {"rnp": False}})
    r = client.post("/run/rnp").json()
    assert r["status"] == "ok"
    assert r["result"]["skipped"] == {"fitness_kzn": "feature disabled"}
    assert set(r["result"]["projects"]) == {"dental_msk", "beauty_spb"}
    assert not sheet_file(env, "fitness_kzn", "РНП").exists()  # в таблицу проекта ничего не писали
    assert sheet_file(env, "dental_msk", "РНП").exists()

    manual = client.post("/run/rnp", params={"project_id": "fitness_kzn"}).json()  # ручной запуск по проекту
    assert manual["status"] == "ok" and manual["result"]["projects"] == {}
    assert manual["result"]["skipped"] == {"fitness_kzn": "feature disabled"}


def test_disabled_alerts_skips_only_that_project(env, client):
    set_features(env, {"beauty_spb": {"alerts": False}})
    r = client.post("/run/alerts").json()
    assert r["result"]["skipped"] == {"beauty_spb": "feature disabled"}
    assert r["result"]["projects"]["dental_msk"]["sent"] == ["high_cpl"]  # соседний проект не затронут
    alert_msgs = [m for m in client.get("/outbox").json() if m["kind"] == "alert"]
    assert {m["project_id"] for m in alert_msgs} == {"dental_msk"}  # у beauty_spb есть проблемы, но алертов нет


def test_disabled_weekly_report_from_example_yaml(client):
    """В примере projects.yaml у beauty_spb выключен weekly_report."""
    r = client.post("/run/report").json()
    assert r["status"] == "ok"
    assert r["result"]["skipped"] == {"beauty_spb": "feature disabled"}
    assert set(r["result"]["projects"]) == {"dental_msk", "fitness_kzn"}
    reports = [m for m in client.get("/outbox").json() if m["kind"] == "report"]
    assert {m["project_id"] for m in reports} == {"dental_msk", "fitness_kzn"}


def test_scheduled_run_respects_features(env, client):
    """Плановый запуск (APScheduler) идёт через ту же функцию — флаг действует и там."""
    set_features(env, {"dental_msk": {"rnp": False, "alerts": False}})
    rt = client.app.state.runtime
    for job in ("rnp", "alerts"):
        res = client.portal.call(rt.run_job, job, "schedule")
        assert res["result"]["skipped"] == {"dental_msk": "feature disabled"}
        assert "dental_msk" not in res["result"]["projects"]
    runs = client.get("/runs").json()
    assert runs[0]["trigger"] == "schedule" and runs[0]["summary"]["skipped"] == {"dental_msk": "feature disabled"}


# ---------------------------------------------------------------- приём лидов

LEAD = {"external_id": "L-1", "name": "Анна", "phone": "+79991234567"}
META_EVENT = {"object": "page", "entry": [{"id": "102030405060708", "changes": [{"field": "leadgen", "value": {
    "leadgen_id": "42", "page_id": "102030405060708",
    "field_data": [{"name": "full_name", "values": ["Мария"]}, {"name": "phone_number", "values": ["+7900"]}]}}]}]}


def test_disabled_leads_webhook_writes_nothing(env, client):
    set_features(env, {"fitness_kzn": {"leads_webhook": False}, "dental_msk": {"leads_webhook": False}})
    rt = client.app.state.runtime

    r = client.post("/webhooks/lead/fitness_kzn", json=LEAD)
    assert r.status_code == 200 and r.json() == {"status": "disabled", "project_id": "fitness_kzn"}
    tilda = client.post("/webhooks/lead/fitness_kzn", data={"Name": "A", "Phone": "1", "tranid": "t"})
    assert tilda.json() == {"status": "disabled", "project_id": "fitness_kzn"}
    meta = client.post("/webhooks/meta/dental_msk", json=META_EVENT)
    assert meta.status_code == 200 and meta.json() == {"status": "disabled", "project_id": "dental_msk"}
    shared = client.post("/webhooks/meta", json=META_EVENT).json()
    assert shared["status"] == "ok" and shared["results"] == [{"status": "disabled", "project_id": "dental_msk"}]

    assert not sheet_file(env, "fitness_kzn", "Лиды").exists()
    assert not sheet_file(env, "dental_msk", "Лиды").exists()
    assert [m for m in client.get("/outbox").json() if m["kind"] == "lead"] == []
    assert not rt.storage.lead_processed("fitness_kzn", "L-1")
    assert not rt.storage.lead_processed("dental_msk", "meta:42")

    # соседний проект с включённым модулем работает
    assert client.post("/webhooks/lead/beauty_spb", json=LEAD).json()["status"] == "ok"

    # модуль включили обратно — тот же лид принимается (не считается дублем)
    set_features(env, {"fitness_kzn": None})
    assert client.post("/webhooks/lead/fitness_kzn", json=LEAD).json()["status"] == "ok"


def test_disabled_leads_webhook_still_checks_secret(env, client, monkeypatch):
    """Статус disabled не раскрывается без секрета."""
    monkeypatch.setenv("WEBHOOK_SECRET_DENTAL", "s3cr3t")
    set_features(env, {"dental_msk": {"leads_webhook": False}})
    assert client.post("/webhooks/lead/dental_msk", json=LEAD).status_code == 403
    ok = client.post("/webhooks/lead/dental_msk?secret=s3cr3t", json=LEAD).json()
    assert ok == {"status": "disabled", "project_id": "dental_msk"}


# ---------------------------------------------------------------- /health

def test_health_features_summary(env, client):
    set_features(env, {"fitness_kzn": {"rnp": False, "leads_webhook": False}})
    h = client.get("/health").json()
    assert h["status"] == "ok"
    s = h["projects"]
    assert s["active"] == 3
    assert s["enabled_by_feature"] == {"rnp": 2, "alerts": 3, "weekly_report": 2, "leads_webhook": 2}
    fitness = next(p for p in s["projects"] if p["project_id"] == "fitness_kzn")
    assert fitness["features"] == {"rnp": False, "alerts": True, "weekly_report": True, "leads_webhook": False}
    text = str(h)
    for secret_like in ("google_sheet_id", "telegram_chat_id", "token", "1AbCdEf", "-100"):
        assert secret_like not in text


def test_health_hides_project_list_without_api_key(client):
    client.app.state.runtime.settings.api_token = "t0k"
    anon = client.get("/health")
    assert anon.status_code == 200  # Docker healthcheck работает без ключа
    assert "projects" not in anon.json()["projects"] and anon.json()["projects"]["active"] == 3
    authed = client.get("/health", headers={"X-API-Key": "t0k"}).json()
    assert len(authed["projects"]["projects"]) == 3


def test_health_survives_broken_projects_yaml(env, client):
    (env / "projects.yaml").write_text("projects: [ {project_id: x", encoding="utf-8")
    r = client.get("/health")
    assert r.status_code == 200 and "error" in r.json()["projects"]
