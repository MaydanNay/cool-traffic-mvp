"""SQLite (state.db): лог запусков, антиспам алертов, журнал исходящих сообщений."""
from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job         TEXT NOT NULL,
    trigger     TEXT NOT NULL,
    started_at  TEXT NOT NULL,
    finished_at TEXT,
    status      TEXT NOT NULL,
    summary     TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_job ON runs(job, id);

CREATE TABLE IF NOT EXISTS alert_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  TEXT NOT NULL,
    alert_type  TEXT NOT NULL,
    fingerprint TEXT NOT NULL DEFAULT '',
    date_bucket TEXT NOT NULL,
    severity    TEXT NOT NULL,
    message     TEXT,
    sent_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alert_key ON alert_log(project_id, alert_type, fingerprint, sent_at);

CREATE TABLE IF NOT EXISTS processed_leads (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  TEXT NOT NULL,
    external_id TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    UNIQUE (project_id, external_id)
);

CREATE TABLE IF NOT EXISTS outbox (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL,
    project_id TEXT,
    chat_id    TEXT,
    status     TEXT NOT NULL,
    text       TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ui_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


class Storage:
    def __init__(self, path: str):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._lock = threading.Lock()
        with closing(self._conn()) as conn, conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(SCHEMA)

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    # closing(): соединение закрывается сразу (with conn только коммитит), conn: — commit/rollback
    def _exec(self, sql: str, params: tuple = ()) -> tuple[int | None, int]:
        """Возвращает (lastrowid, rowcount)."""
        with self._lock, closing(self._conn()) as conn, conn:
            cur = conn.execute(sql, params)
            return cur.lastrowid, cur.rowcount

    def _query(self, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
        with self._lock, closing(self._conn()) as conn, conn:
            return conn.execute(sql, params).fetchall()

    # ------------------------------------------------------------ runs
    def start_run(self, job: str, trigger: str) -> int:
        rowid, _ = self._exec(
            "INSERT INTO runs(job, trigger, started_at, status) VALUES (?,?,?, 'running')",
            (job, trigger, _iso(utcnow())),
        )
        return int(rowid)

    def finish_run(self, run_id: int, status: str, summary: Any) -> None:
        self._exec(
            "UPDATE runs SET finished_at=?, status=?, summary=? WHERE id=?",
            (_iso(utcnow()), status, json.dumps(summary, ensure_ascii=False, default=str), run_id),
        )

    def last_runs(self) -> dict[str, dict]:
        rows = self._query(
            """SELECT r.* FROM runs r
               JOIN (SELECT job, MAX(id) AS id FROM runs GROUP BY job) m ON m.id = r.id"""
        )
        result = {}
        for r in rows:
            result[r["job"]] = {
                "run_id": r["id"],
                "trigger": r["trigger"],
                "started_at": r["started_at"],
                "finished_at": r["finished_at"],
                "status": r["status"],
            }
        return result

    def last_success_at(self, job: str) -> str | None:
        rows = self._query(
            "SELECT started_at FROM runs WHERE job=? AND status IN ('ok','partial') ORDER BY id DESC LIMIT 1",
            (job,),
        )
        return rows[0]["started_at"] if rows else None

    def has_runs(self, job: str) -> bool:
        return bool(self._query("SELECT 1 FROM runs WHERE job=? LIMIT 1", (job,)))

    def recent_runs(self, limit: int = 30) -> list[dict]:
        rows = self._query("SELECT * FROM runs ORDER BY id DESC LIMIT ?", (limit,))
        out = []
        for r in rows:
            d = dict(r)
            try:
                d["summary"] = json.loads(d["summary"]) if d["summary"] else None
            except ValueError:
                pass
            out.append(d)
        return out

    def mark_stale_runs(self) -> None:
        """Запуски, оборванные рестартом процесса, помечаем как прерванные."""
        self._exec("UPDATE runs SET status='interrupted' WHERE status='running'")

    # ------------------------------------------------------------ alerts
    def alert_sent_recently(
        self, project_id: str, alert_type: str, fingerprint: str, cooldown_hours: float
    ) -> bool:
        since = _iso(utcnow() - timedelta(hours=cooldown_hours))
        rows = self._query(
            """SELECT 1 FROM alert_log
               WHERE project_id=? AND alert_type=? AND fingerprint=? AND sent_at > ?
               LIMIT 1""",
            (project_id, alert_type, fingerprint, since),
        )
        return bool(rows)

    def record_alert(
        self,
        project_id: str,
        alert_type: str,
        fingerprint: str,
        severity: str,
        message: str,
        cooldown_hours: float,
    ) -> None:
        now = utcnow()
        bucket_seconds = max(int(cooldown_hours * 3600), 60)
        bucket = str(int(now.timestamp()) // bucket_seconds)
        self._exec(
            """INSERT INTO alert_log(project_id, alert_type, fingerprint, date_bucket, severity, message, sent_at)
               VALUES (?,?,?,?,?,?,?)""",
            (project_id, alert_type, fingerprint, bucket, severity, message, _iso(now)),
        )

    # ------------------------------------------------------------ leads
    def claim_lead(self, project_id: str, external_id: str) -> bool:
        """Атомарно резервирует лид. False — такой external_id уже обработан (дубль).
        UNIQUE + INSERT OR IGNORE защищает и от двух одновременных одинаковых вебхуков."""
        _, rowcount = self._exec(
            "INSERT OR IGNORE INTO processed_leads(project_id, external_id, created_at) VALUES (?,?,?)",
            (project_id, external_id, _iso(utcnow())),
        )
        return rowcount == 1

    def release_lead(self, project_id: str, external_id: str) -> None:
        """Снимает резерв, если лид не удалось записать — повторная доставка обработает его заново."""
        self._exec("DELETE FROM processed_leads WHERE project_id=? AND external_id=?", (project_id, external_id))

    def lead_processed(self, project_id: str, external_id: str) -> bool:
        return bool(self._query(
            "SELECT 1 FROM processed_leads WHERE project_id=? AND external_id=?", (project_id, external_id)
        ))

    # ------------------------------------------------------------ outbox
    def add_outbox(self, kind: str, project_id: str | None, chat_id: str | None, status: str, text: str) -> None:
        self._exec(
            "INSERT INTO outbox(kind, project_id, chat_id, status, text, created_at) VALUES (?,?,?,?,?,?)",
            (kind, project_id, chat_id, status, text, _iso(utcnow())),
        )

    def recent_outbox(self, limit: int = 20) -> list[dict]:
        rows = self._query("SELECT * FROM outbox ORDER BY id DESC LIMIT ?", (limit,))
        return [dict(r) for r in rows]

    # ------------------------------------------------------------ ui_settings
    def get_ui_settings(self) -> dict[str, Any]:
        """Возвращает сохранённые в UI настройки времени и часового пояса."""
        rows = self._query("SELECT key, value FROM ui_settings")
        out: dict[str, Any] = {}
        for r in rows:
            try:
                out[r["key"]] = json.loads(r["value"])
            except Exception:
                out[r["key"]] = r["value"]
        return out

    def save_ui_settings(self, values: dict[str, Any]) -> None:
        """Сохраняет настройки времени и часового пояса в SQLite."""
        with self._lock, closing(self._conn()) as conn, conn:
            for k, v in values.items():
                conn.execute(
                    "INSERT INTO ui_settings(key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (k, json.dumps(v, ensure_ascii=False)),
                )
