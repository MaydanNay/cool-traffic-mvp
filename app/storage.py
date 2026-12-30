"""SQLite (state.db): лог запусков, антиспам алертов, журнал исходящих сообщений."""
from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import closing
from datetime import date, datetime, time, timedelta, timezone, tzinfo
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

CREATE TABLE IF NOT EXISTS attribution_events (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id         TEXT NOT NULL UNIQUE,
    project_id       TEXT NOT NULL,
    source           TEXT NOT NULL,
    external_id      TEXT,
    ad_id            TEXT,
    campaign_id      TEXT,
    fbclid           TEXT,
    fbc              TEXT,
    fbp              TEXT,
    phone_hash       TEXT,
    email_hash       TEXT,
    spend            REAL NOT NULL DEFAULT 0,
    raw_payload_json TEXT NOT NULL,
    created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attr_phone ON attribution_events(project_id, phone_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_attr_ext ON attribution_events(project_id, external_id);

CREATE TABLE IF NOT EXISTS conversion_deliveries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id   TEXT NOT NULL,
    project_id TEXT NOT NULL,
    event_name TEXT NOT NULL,
    value      REAL NOT NULL DEFAULT 0,
    currency   TEXT NOT NULL,
    status     TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (event_id, project_id)
);

CREATE TABLE IF NOT EXISTS onboarding_runs (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    brief_id          TEXT NOT NULL UNIQUE,
    project_id        TEXT NOT NULL,
    client_name       TEXT NOT NULL,
    status            TEXT NOT NULL,
    drive_folder_id   TEXT,
    sheet_id          TEXT,
    telegram_topic_id TEXT,
    tasks_json        TEXT NOT NULL,
    yaml_snippet      TEXT,
    error             TEXT,
    created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS creative_playbooks (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id     TEXT NOT NULL,
    workspace_id   TEXT,
    ad_id          TEXT NOT NULL,
    ad_name        TEXT,
    campaign_id    TEXT,
    campaign_name  TEXT,
    adset_id       TEXT,
    adset_name     TEXT,
    creative_id    TEXT,
    niche          TEXT,
    offer          TEXT,
    audience       TEXT,
    spend          REAL NOT NULL DEFAULT 0,
    impressions    INTEGER NOT NULL DEFAULT 0,
    clicks         INTEGER NOT NULL DEFAULT 0,
    leads          INTEGER NOT NULL DEFAULT 0,
    ctr            REAL,
    cpl            REAL,
    revenue        REAL NOT NULL DEFAULT 0,
    roas           REAL,
    romi           REAL,
    score          REAL NOT NULL DEFAULT 0,
    preview_url    TEXT,
    copy_text      TEXT,
    period_from    TEXT NOT NULL,
    period_to      TEXT NOT NULL,
    fetched_at     TEXT NOT NULL,
    notion_page_id TEXT,
    raw_json       TEXT NOT NULL DEFAULT '{}',
    UNIQUE (project_id, ad_id, period_from, period_to)
);
CREATE INDEX IF NOT EXISTS idx_playbooks_project_period
    ON creative_playbooks(project_id, period_to, score DESC);
CREATE INDEX IF NOT EXISTS idx_playbooks_workspace_period
    ON creative_playbooks(workspace_id, period_to, score DESC);

CREATE TABLE IF NOT EXISTS capi_leads (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id            TEXT NOT NULL,
    external_id           TEXT NOT NULL,
    source                TEXT NOT NULL DEFAULT 'whatsapp',
    crm_mode              TEXT NOT NULL DEFAULT 'manual',
    lead_name             TEXT,
    phone                 TEXT,
    phone_hash            TEXT,
    region                TEXT,
    ad_id                 TEXT,
    ad_name               TEXT,
    campaign_id           TEXT,
    campaign_name         TEXT,
    ctwa_clid             TEXT,
    stage                 TEXT NOT NULL DEFAULT 'new',
    value                 REAL NOT NULL DEFAULT 0,
    currency              TEXT NOT NULL DEFAULT 'KZT',
    qualified_event_id    TEXT,
    purchase_event_id     TEXT,
    capi_status           TEXT NOT NULL DEFAULT 'not_sent',
    capi_error            TEXT,
    closed_at             TEXT,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL,
    UNIQUE (project_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_capi_leads_proj_date ON capi_leads(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_capi_leads_stage ON capi_leads(project_id, stage, capi_status);
"""


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def _day_start(raw: str, tz: tzinfo, shift_days: int = 0) -> str | None:
    """Начало дня YYYY-MM-DD в поясе tz как время UTC. None, если дата не разобрана."""
    try:
        day = date.fromisoformat(raw.strip()[:10]) + timedelta(days=shift_days)
        return _iso(datetime.combine(day, time.min, tzinfo=tz))
    except (ValueError, OverflowError):
        return None


def _add_day_filter(
    clauses: list[str], params: list[Any], column: str, date_from: str | None, date_to: str | None, tz: tzinfo
) -> None:
    """Дни фильтра считаются в поясе сервиса, а в базе время хранится в UTC."""
    if date_from and (start := _day_start(date_from, tz)):
        clauses.append(f"datetime({column}) >= datetime(?)")
        params.append(start)
    if date_to and (end := _day_start(date_to, tz, 1)):
        clauses.append(f"datetime({column}) < datetime(?)")
        params.append(end)


class Storage:
    def __init__(self, path: str):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._lock = threading.Lock()
        with closing(self._conn()) as conn, conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(SCHEMA)
            cols = {row["name"] for row in conn.execute("PRAGMA table_info(capi_leads)").fetchall()}
            if "closed_at" not in cols:
                conn.execute("ALTER TABLE capi_leads ADD COLUMN closed_at TEXT")
            if "attributed_at" not in cols:
                conn.execute("ALTER TABLE capi_leads ADD COLUMN attributed_at TEXT")
            # Идемпотентный бэкфилл: старые оплаченные сделки получают дату последнего изменения/создания
            conn.execute(
                "UPDATE capi_leads SET closed_at = COALESCE(updated_at, created_at) "
                "WHERE stage = 'won' AND closed_at IS NULL"
            )
            # Один раз: CRM присылала суммы в тенге с подписью RUB. Меняем подпись, суммы те же.
            if conn.execute("PRAGMA user_version").fetchone()[0] < 1:
                conn.execute("UPDATE capi_leads SET currency='KZT' WHERE currency='RUB'")
                conn.execute("PRAGMA user_version = 1")

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=30)
        conn.row_factory = sqlite3.Row
        # Встроенная LOWER в SQLite не понижает кириллицу: поиск по русским именам ничего не находил
        conn.create_function("LOWER", 1, lambda v: v.lower() if isinstance(v, str) else v, deterministic=True)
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

    # ------------------------------------------------------------ attribution & CAPI
    def record_attribution_event(
        self,
        *,
        event_id: str,
        project_id: str,
        source: str,
        external_id: str | None = None,
        ad_id: str | None = None,
        campaign_id: str | None = None,
        fbclid: str | None = None,
        fbc: str | None = None,
        fbp: str | None = None,
        phone_hash: str | None = None,
        email_hash: str | None = None,
        spend: float = 0.0,
        raw_payload: dict[str, Any] | None = None,
        created_at: str | None = None,
    ) -> bool:
        """Сохраняет событие атрибуции. Возвращает False при дубле event_id."""
        _, rowcount = self._exec(
            """INSERT OR IGNORE INTO attribution_events(
                event_id, project_id, source, external_id, ad_id, campaign_id,
                fbclid, fbc, fbp, phone_hash, email_hash, spend, raw_payload_json, created_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                event_id,
                project_id,
                source,
                external_id,
                ad_id,
                campaign_id,
                fbclid,
                fbc,
                fbp,
                phone_hash,
                email_hash,
                float(spend or 0.0),
                json.dumps(raw_payload or {}, ensure_ascii=False),
                created_at or _iso(utcnow()),
            ),
        )
        return rowcount == 1

    def find_attribution_by_external_id(self, project_id: str, external_id: str) -> dict | None:
        rows = self._query(
            "SELECT * FROM attribution_events WHERE project_id=? AND external_id=? ORDER BY id ASC LIMIT 1",
            (project_id, external_id),
        )
        return dict(rows[0]) if rows else None

    def update_attribution_phone_hash(self, project_id: str, external_id: str, phone_hash: str) -> int:
        """Обновляет phone_hash у ранее записанных событий того же диалога, где телефон ещё не был известен."""
        if not phone_hash or not external_id:
            return 0
        _, rowcount = self._exec(
            """UPDATE attribution_events
               SET phone_hash=?
               WHERE project_id=? AND external_id=? AND (phone_hash IS NULL OR phone_hash = '')""",
            (phone_hash, project_id, external_id),
        )
        return rowcount

    def find_attribution_by_phone_hash(
        self, project_id: str, phone_hash: str, since_iso: str, until_iso: str
    ) -> dict | None:
        rows = self._query(
            """SELECT * FROM attribution_events
               WHERE project_id=? AND phone_hash=? AND source != 'crm'
                 AND created_at >= ? AND created_at <= ?
               ORDER BY (ad_id IS NOT NULL AND ad_id != '') DESC, created_at DESC, id DESC LIMIT 1""",
            (project_id, phone_hash, since_iso, until_iso),
        )
        return dict(rows[0]) if rows else None

    def list_attribution_events(self, project_id: str | None = None) -> list[dict]:
        if project_id:
            rows = self._query(
                "SELECT * FROM attribution_events WHERE project_id=? ORDER BY id ASC", (project_id,)
            )
        else:
            rows = self._query("SELECT * FROM attribution_events ORDER BY id ASC")
        return [dict(r) for r in rows]

    def get_delivery(self, project_id: str, event_id: str) -> dict | None:
        rows = self._query(
            "SELECT * FROM conversion_deliveries WHERE project_id=? AND event_id=?",
            (project_id, event_id),
        )
        return dict(rows[0]) if rows else None

    def upsert_delivery(
        self,
        *,
        event_id: str,
        project_id: str,
        event_name: str,
        value: float,
        currency: str,
        status: str,
        attempts: int,
        last_error: str | None = None,
    ) -> None:
        """Создаёт или обновляет запись о доставке конверсии в Meta CAPI."""
        self._exec(
            """INSERT INTO conversion_deliveries(
                event_id, project_id, event_name, value, currency, status, attempts, last_error, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(event_id, project_id) DO UPDATE SET
                event_name=excluded.event_name,
                value=excluded.value,
                currency=excluded.currency,
                status=excluded.status,
                attempts=excluded.attempts,
                last_error=excluded.last_error,
                updated_at=excluded.updated_at""",
            (
                event_id,
                project_id,
                event_name,
                float(value or 0.0),
                currency,
                status,
                attempts,
                last_error,
                _iso(utcnow()),
            ),
        )

    def list_deliveries(self, project_id: str | None = None) -> list[dict]:
        if project_id:
            rows = self._query(
                "SELECT * FROM conversion_deliveries WHERE project_id=? ORDER BY id ASC", (project_id,)
            )
        else:
            rows = self._query("SELECT * FROM conversion_deliveries ORDER BY id ASC")
        return [dict(r) for r in rows]

    @staticmethod
    def _deliveries_where(
        project_id: str | None,
        project_ids: list[str] | None,
        date_from: str | None,
        date_to: str | None,
        tz: tzinfo,
        status: str | None,
    ) -> tuple[str | None, list[Any]]:
        """Условие выборки журнала. None вместо условия: у рабочего пространства нет проектов."""
        clauses: list[str] = []
        params: list[Any] = []
        if project_id:
            clauses.append("project_id=?")
            params.append(project_id)
        elif project_ids is not None:
            if not project_ids:
                return None, []
            placeholders = ",".join("?" for _ in project_ids)
            clauses.append(f"project_id IN ({placeholders})")
            params.extend(project_ids)
        _add_day_filter(clauses, params, "updated_at", date_from, date_to, tz)
        if status:
            if status == "ok":
                clauses.append("status='sent'")
            elif status == "error":
                clauses.append("status='failed'")
            elif status == "test":
                clauses.append("status IN ('mock', 'dry_run')")
            else:
                clauses.append("status=?")
                params.append(status)
        return (f"WHERE {' AND '.join(clauses)}" if clauses else ""), params

    def delivery_stats(
        self,
        *,
        project_id: str | None = None,
        project_ids: list[str] | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        tz: tzinfo = timezone.utc,
        status: str | None = None,
    ) -> list[dict]:
        """Число событий по всему журналу, сгруппированное по названию, статусу и причине ошибки."""
        where, params = self._deliveries_where(project_id, project_ids, date_from, date_to, tz, status)
        if where is None:
            return []
        rows = self._query(
            f"SELECT event_name, status, last_error, COUNT(*) AS cnt FROM conversion_deliveries {where} "
            "GROUP BY event_name, status, last_error",
            tuple(params),
        )
        return [dict(r) for r in rows]

    def list_deliveries_filtered(
        self,
        *,
        project_id: str | None = None,
        project_ids: list[str] | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        tz: tzinfo = timezone.utc,
        status: str | None = None,
        limit: int = 200,
    ) -> list[dict]:
        """Возвращает журнал доставок Meta CAPI с фильтрами по проекту, датам и статусу."""
        where, params = self._deliveries_where(project_id, project_ids, date_from, date_to, tz, status)
        if where is None:
            return []
        params.append(max(1, min(int(limit), 500)))
        rows = self._query(
            f"SELECT * FROM conversion_deliveries {where} ORDER BY updated_at DESC, id DESC LIMIT ?",
            tuple(params),
        )
        return [dict(r) for r in rows]

    # ------------------------------------------------------------ capi_leads
    def get_capi_lead(self, lead_id: int) -> dict | None:
        rows = self._query("SELECT * FROM capi_leads WHERE id=?", (lead_id,))
        return dict(rows[0]) if rows else None

    def find_capi_lead_by_external(self, project_id: str, external_id: str) -> dict | None:
        rows = self._query(
            "SELECT * FROM capi_leads WHERE project_id=? AND external_id=? LIMIT 1",
            (project_id, external_id),
        )
        return dict(rows[0]) if rows else None

    def find_capi_lead_by_phone_hash(self, project_id: str, phone_hash: str) -> dict | None:
        rows = self._query(
            """SELECT * FROM capi_leads
               WHERE project_id=? AND phone_hash=?
               ORDER BY (ad_id IS NOT NULL AND ad_id != '') DESC, created_at DESC, id DESC LIMIT 1""",
            (project_id, phone_hash),
        )
        return dict(rows[0]) if rows else None

    def upsert_capi_lead(
        self,
        *,
        project_id: str,
        external_id: str,
        source: str = "whatsapp",
        crm_mode: str = "manual",
        lead_name: str | None = None,
        phone: str | None = None,
        phone_hash: str | None = None,
        region: str | None = None,
        ad_id: str | None = None,
        ad_name: str | None = None,
        campaign_id: str | None = None,
        campaign_name: str | None = None,
        ctwa_clid: str | None = None,
        stage: str = "new",
        value: float | None = None,
        currency: str = "KZT",
        qualified_event_id: str | None = None,
        purchase_event_id: str | None = None,
        capi_status: str | None = None,
        capi_error: str | None = None,
        closed_at: str | None = None,
        created_at: str | None = None,
        ad_click_at: str | None = None,
    ) -> dict:
        """Идемпотентно создаёт или обновляет заявку в единой базе capi_leads,
        не затирая уже известные ad_id / ctwa_clid / qualified_event_id / purchase_event_id."""
        now_iso = _iso(utcnow())
        c_at = created_at or now_iso
        existing = self.find_capi_lead_by_external(project_id, external_id)
        if not existing:
            init_closed = closed_at or (now_iso if stage == "won" else None)
            self._exec(
                """INSERT INTO capi_leads(
                    project_id, external_id, source, crm_mode, lead_name, phone, phone_hash,
                    region, ad_id, ad_name, campaign_id, campaign_name, ctwa_clid,
                    stage, value, currency, qualified_event_id, purchase_event_id,
                    capi_status, capi_error, closed_at, created_at, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    project_id,
                    external_id,
                    source or "whatsapp",
                    crm_mode or "manual",
                    lead_name,
                    phone,
                    phone_hash,
                    region,
                    ad_id,
                    ad_name,
                    campaign_id,
                    campaign_name,
                    ctwa_clid,
                    stage or "new",
                    float(value or 0.0),
                    (currency or "KZT").upper(),
                    qualified_event_id,
                    purchase_event_id,
                    capi_status or "not_sent",
                    capi_error,
                    init_closed,
                    c_at,
                    now_iso,
                ),
            )
            return self.find_capi_lead_by_external(project_id, external_id)  # type: ignore[return-value]

        # Новый переход по рекламе заново открывает окно атрибуции. Дата заявки остаётся прежней.
        new_click = bool(
            ad_click_at
            and (
                (ctwa_clid and ctwa_clid != existing.get("ctwa_clid"))
                or (ad_id and ad_id != existing.get("ad_id"))
                # В директе Instagram метки клика нет: сама метка объявления означает новый переход
                or (ad_id and source == "instagram" and not ctwa_clid)
            )
            and ad_click_at > (existing.get("attributed_at") or existing.get("created_at") or "")
        )
        # CRM хранит метку первой сделки: она не должна затирать метку из переписки
        if source == "crm":
            ad_id = None if existing.get("ad_id") else ad_id
            ad_name = None if existing.get("ad_name") else ad_name
            campaign_id = None if existing.get("campaign_id") else campaign_id
            campaign_name = None if existing.get("campaign_name") else campaign_name
            ctwa_clid = None if existing.get("ctwa_clid") else ctwa_clid

        stage_rank = {"lost": 0, "new": 1, "in_progress": 2, "qualified": 3, "won": 4}
        cur_stage = existing.get("stage") or "new"
        next_stage = cur_stage
        if stage and (
            stage_rank.get(stage, 1) >= stage_rank.get(cur_stage, 1)
            or (stage == "lost" and cur_stage != "won")
        ):
            next_stage = stage

        next_value = (
            float(value)
            if value is not None and float(value) > 0
            else float(existing.get("value") or 0.0)
        )
        # Валюта относится к сумме: сообщение без суммы не должно менять валюту прежней покупки
        next_currency = currency if value is not None and float(value) > 0 else existing.get("currency")
        if next_stage == "won":
            fallback_existing_closed = (
                (existing.get("updated_at") or existing.get("created_at"))
                if cur_stage == "won"
                else None
            )
            next_closed_at = existing.get("closed_at") or fallback_existing_closed or closed_at or now_iso
        else:
            next_closed_at = None
        self._exec(
            """UPDATE capi_leads SET
                source = COALESCE(NULLIF(?, ''), source),
                crm_mode = COALESCE(NULLIF(?, ''), crm_mode),
                lead_name = COALESCE(NULLIF(?, ''), lead_name),
                phone = COALESCE(NULLIF(?, ''), phone),
                phone_hash = COALESCE(NULLIF(?, ''), phone_hash),
                region = COALESCE(NULLIF(?, ''), region),
                ad_id = COALESCE(NULLIF(?, ''), ad_id),
                ad_name = COALESCE(NULLIF(?, ''), ad_name),
                campaign_id = COALESCE(NULLIF(?, ''), campaign_id),
                campaign_name = COALESCE(NULLIF(?, ''), campaign_name),
                ctwa_clid = COALESCE(NULLIF(?, ''), ctwa_clid),
                stage = ?,
                value = ?,
                currency = ?,
                qualified_event_id = COALESCE(qualified_event_id, ?),
                purchase_event_id = COALESCE(purchase_event_id, ?),
                capi_status = COALESCE(?, capi_status),
                capi_error = COALESCE(?, capi_error),
                closed_at = ?,
                updated_at = ?
               WHERE id = ?""",
            (
                source,
                crm_mode,
                lead_name,
                phone,
                phone_hash,
                region,
                ad_id,
                ad_name,
                campaign_id,
                campaign_name,
                ctwa_clid,
                next_stage,
                next_value,
                (next_currency or "KZT").upper(),
                qualified_event_id,
                purchase_event_id,
                capi_status,
                capi_error,
                next_closed_at,
                now_iso,
                existing["id"],
            ),
        )
        if new_click:
            self._exec(
                """UPDATE capi_leads SET attributed_at = ?,
                    capi_error = CASE WHEN capi_status = 'out_of_window' THEN NULL ELSE capi_error END,
                    capi_status = CASE WHEN capi_status = 'out_of_window' THEN 'not_sent' ELSE capi_status END
                   WHERE id = ?""",
                (ad_click_at, existing["id"]),
            )
        return self.get_capi_lead(existing["id"])  # type: ignore[return-value]

    def update_capi_lead_stage(
        self,
        lead_id: int,
        *,
        stage: str | None = None,
        value: float | None = None,
        currency: str | None = None,
        qualified_event_id: str | None = None,
        purchase_event_id: str | None = None,
        capi_status: str | None = None,
        capi_error: str | None = None,
        closed_at: str | None = None,
        clear_error: bool = False,
    ) -> dict | None:
        """Обновляет этап воронки и статус отправки CAPI для заявки (не затирая event_id).

        Без stage и value меняет только статус отправки."""
        existing = self.get_capi_lead(lead_id)
        if not existing:
            return None
        stage = stage or existing["stage"]
        next_value = float(value) if value is not None else float(existing.get("value") or 0.0)
        next_cur = (currency or existing.get("currency") or "KZT").upper()
        next_q_id = existing.get("qualified_event_id") or qualified_event_id
        next_p_id = existing.get("purchase_event_id") or purchase_event_id
        next_status = capi_status if capi_status is not None else existing.get("capi_status") or "not_sent"
        next_error = None if clear_error else (capi_error if capi_error is not None else existing.get("capi_error"))
        now_iso = _iso(utcnow())
        if stage == "won":
            fallback_existing_closed = (
                (existing.get("updated_at") or existing.get("created_at"))
                if existing.get("stage") == "won"
                else None
            )
            next_closed_at = existing.get("closed_at") or fallback_existing_closed or closed_at or now_iso
        else:
            next_closed_at = None
        self._exec(
            """UPDATE capi_leads SET
                stage=?, value=?, currency=?,
                qualified_event_id=?, purchase_event_id=?,
                capi_status=?, capi_error=?, closed_at=?, updated_at=?
               WHERE id=?""",
            (
                stage,
                next_value,
                next_cur,
                next_q_id,
                next_p_id,
                next_status,
                next_error,
                next_closed_at,
                now_iso,
                lead_id,
            ),
        )
        return self.get_capi_lead(lead_id)

    def capi_leads_for_analytics(self, project_id: str, start: datetime, end: datetime) -> list[dict]:
        """Возвращает заявки, созданные ИЛИ оплаченные (closed_at) в [start, end)."""
        s_iso, e_iso = _iso(start), _iso(end)
        rows = self._query(
            "SELECT * FROM capi_leads WHERE project_id=? AND ("
            "(datetime(created_at) >= datetime(?) AND datetime(created_at) < datetime(?)) OR "
            "(closed_at IS NOT NULL AND datetime(closed_at) >= datetime(?) AND datetime(closed_at) < datetime(?))"
            ") ORDER BY created_at DESC, id DESC",
            (project_id, s_iso, e_iso, s_iso, e_iso),
        )
        return [dict(r) for r in rows]

    def capi_leads_created_between(self, project_id: str, start: datetime, end: datetime) -> list[dict]:
        """Все заявки проекта за [start, end) без ограничения по числу: по ним считаются итоги."""
        rows = self._query(
            "SELECT * FROM capi_leads WHERE project_id=? "
            "AND datetime(created_at) >= datetime(?) AND datetime(created_at) < datetime(?) "
            "ORDER BY created_at DESC, id DESC",
            (project_id, _iso(start), _iso(end)),
        )
        return [dict(r) for r in rows]

    def _capi_leads_where(
        self,
        *,
        project_id: str | None = None,
        project_ids: list[str] | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        tz: tzinfo = timezone.utc,
        stage: str | None = None,
        capi_status: str | None = None,
        q: str | None = None,
    ) -> tuple[str, list[Any]] | None:
        clauses: list[str] = []
        params: list[Any] = []
        if project_id:
            clauses.append("project_id=?")
            params.append(project_id)
        elif project_ids is not None:
            if not project_ids:
                return None
            placeholders = ",".join("?" for _ in project_ids)
            clauses.append(f"project_id IN ({placeholders})")
            params.extend(project_ids)
        _add_day_filter(clauses, params, "created_at", date_from, date_to, tz)
        if stage:
            clauses.append("stage=?")
            params.append(stage)
        if capi_status:
            if capi_status == "ok":
                clauses.append("capi_status='sent'")
            elif capi_status == "test":
                clauses.append("capi_status IN ('mock', 'dry_run')")
            elif capi_status == "error":
                clauses.append("capi_status IN ('failed', 'out_of_window')")
            else:
                clauses.append("capi_status=?")
                params.append(capi_status)
        if q and q.strip():
            like = f"%{q.strip().lower()}%"
            clauses.append(
                "(LOWER(COALESCE(lead_name,'')) LIKE ? OR LOWER(COALESCE(phone,'')) LIKE ? "
                "OR LOWER(COALESCE(ad_name,'')) LIKE ? OR LOWER(COALESCE(ad_id,'')) LIKE ? "
                "OR LOWER(COALESCE(region,'')) LIKE ?)"
            )
            params.extend([like, like, like, like, like])
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        return where, params

    def count_capi_leads(
        self,
        *,
        project_id: str | None = None,
        project_ids: list[str] | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        tz: tzinfo = timezone.utc,
        stage: str | None = None,
        capi_status: str | None = None,
        q: str | None = None,
    ) -> int:
        built = self._capi_leads_where(
            project_id=project_id,
            project_ids=project_ids,
            date_from=date_from,
            date_to=date_to,
            tz=tz,
            stage=stage,
            capi_status=capi_status,
            q=q,
        )
        if built is None:
            return 0
        where, params = built
        rows = self._query(f"SELECT COUNT(*) AS cnt FROM capi_leads {where}", tuple(params))
        return int(rows[0]["cnt"]) if rows else 0

    def list_capi_leads(
        self,
        *,
        project_id: str | None = None,
        project_ids: list[str] | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        tz: tzinfo = timezone.utc,
        stage: str | None = None,
        capi_status: str | None = None,
        q: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> list[dict]:
        """Возвращает заявки с фильтрами по проекту, датам, этапу, статусу CAPI, поиску и пагинацией."""
        built = self._capi_leads_where(
            project_id=project_id,
            project_ids=project_ids,
            date_from=date_from,
            date_to=date_to,
            tz=tz,
            stage=stage,
            capi_status=capi_status,
            q=q,
        )
        if built is None:
            return []
        where, params = built
        params.append(max(1, min(int(limit), 500)))
        params.append(max(0, int(offset)))
        rows = self._query(
            f"SELECT * FROM capi_leads {where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
            tuple(params),
        )
        return [dict(r) for r in rows]

    def get_cached_creative_previews(self, project_id: str) -> dict[str, str]:
        """Возвращает последние известные непустые preview_url по ad_id из creative_playbooks."""
        rows = self._query(
            """SELECT ad_id, preview_url FROM creative_playbooks
               WHERE project_id=? AND preview_url IS NOT NULL AND preview_url != ''
               ORDER BY period_to DESC, id DESC""",
            (project_id,),
        )
        out: dict[str, str] = {}
        for r in rows:
            aid = str(r["ad_id"] or "").strip()
            if aid and aid not in out:
                out[aid] = str(r["preview_url"])
        return out

    # ------------------------------------------------------------ onboarding
    def get_onboarding_run(self, brief_id: str) -> dict | None:
        rows = self._query("SELECT * FROM onboarding_runs WHERE brief_id=?", (brief_id,))
        return dict(rows[0]) if rows else None

    def save_onboarding_run(
        self,
        *,
        brief_id: str,
        project_id: str,
        client_name: str,
        status: str,
        drive_folder_id: str | None,
        sheet_id: str | None,
        telegram_topic_id: str | None,
        tasks: list[str],
        yaml_snippet: str | None = None,
        error: str | None = None,
    ) -> None:
        """Сохраняет результат онбординга по brief_id."""
        self._exec(
            """INSERT INTO onboarding_runs(
                brief_id, project_id, client_name, status, drive_folder_id, sheet_id,
                telegram_topic_id, tasks_json, yaml_snippet, error, created_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(brief_id) DO UPDATE SET
                status=excluded.status,
                drive_folder_id=excluded.drive_folder_id,
                sheet_id=excluded.sheet_id,
                telegram_topic_id=excluded.telegram_topic_id,
                tasks_json=excluded.tasks_json,
                yaml_snippet=excluded.yaml_snippet,
                error=excluded.error""",
            (
                brief_id,
                project_id,
                client_name,
                status,
                drive_folder_id,
                sheet_id,
                telegram_topic_id,
                json.dumps(tasks, ensure_ascii=False),
                yaml_snippet,
                error,
                _iso(utcnow()),
            ),
        )

    def list_onboarding_runs(self, limit: int = 20) -> list[dict]:
        rows = self._query("SELECT * FROM onboarding_runs ORDER BY id DESC LIMIT ?", (limit,))
        return [dict(r) for r in rows]

    # ------------------------------------------------------------ creative playbooks
    def upsert_creative_playbook(self, item: dict[str, Any]) -> None:
        """Идемпотентно сохраняет или обновляет запись связки/креатива за период."""
        self._exec(
            """INSERT INTO creative_playbooks(
                project_id, workspace_id, ad_id, ad_name, campaign_id, campaign_name,
                adset_id, adset_name, creative_id, niche, offer, audience,
                spend, impressions, clicks, leads, ctr, cpl, revenue, roas, romi, score,
                preview_url, copy_text, period_from, period_to, fetched_at, notion_page_id, raw_json
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(project_id, ad_id, period_from, period_to) DO UPDATE SET
                workspace_id=excluded.workspace_id,
                ad_name=excluded.ad_name,
                campaign_id=excluded.campaign_id,
                campaign_name=excluded.campaign_name,
                adset_id=excluded.adset_id,
                adset_name=excluded.adset_name,
                creative_id=excluded.creative_id,
                niche=excluded.niche,
                offer=excluded.offer,
                audience=excluded.audience,
                spend=excluded.spend,
                impressions=excluded.impressions,
                clicks=excluded.clicks,
                leads=excluded.leads,
                ctr=excluded.ctr,
                cpl=excluded.cpl,
                revenue=excluded.revenue,
                roas=excluded.roas,
                romi=excluded.romi,
                score=excluded.score,
                preview_url=excluded.preview_url,
                copy_text=excluded.copy_text,
                fetched_at=excluded.fetched_at,
                notion_page_id=COALESCE(excluded.notion_page_id, creative_playbooks.notion_page_id),
                raw_json=excluded.raw_json""",
            (
                item["project_id"],
                item.get("workspace_id"),
                item["ad_id"],
                item.get("ad_name"),
                item.get("campaign_id"),
                item.get("campaign_name"),
                item.get("adset_id"),
                item.get("adset_name"),
                item.get("creative_id"),
                item.get("niche"),
                item.get("offer"),
                item.get("audience"),
                float(item.get("spend") or 0.0),
                int(item.get("impressions") or 0),
                int(item.get("clicks") or 0),
                int(item.get("leads") or 0),
                item.get("ctr"),
                item.get("cpl"),
                float(item.get("revenue") or 0.0),
                item.get("roas"),
                item.get("romi"),
                float(item.get("score") or 0.0),
                item.get("preview_url"),
                item.get("copy_text"),
                item["period_from"],
                item["period_to"],
                item["fetched_at"],
                item.get("notion_page_id"),
                json.dumps(item.get("raw_json") or {}, ensure_ascii=False),
            ),
        )

    def set_playbook_notion_page_id(
        self, project_id: str, ad_id: str, period_from: str, period_to: str, notion_page_id: str
    ) -> None:
        self._exec(
            """UPDATE creative_playbooks SET notion_page_id=?
               WHERE project_id=? AND ad_id=? AND period_from=? AND period_to=?""",
            (notion_page_id, project_id, ad_id, period_from, period_to),
        )

    def get_playbook_notion_page_id(
        self, project_id: str, ad_id: str, period_from: str, period_to: str
    ) -> str | None:
        rows = self._query(
            """SELECT notion_page_id FROM creative_playbooks
               WHERE project_id=? AND ad_id=? AND period_from=? AND period_to=?""",
            (project_id, ad_id, period_from, period_to),
        )
        if rows and rows[0]["notion_page_id"]:
            return str(rows[0]["notion_page_id"])
        return None

    def list_creative_playbooks(
        self,
        *,
        project_id: str | None = None,
        workspace_id: str | None = None,
        niche: str | None = None,
        period_from: str | None = None,
        period_to: str | None = None,
        limit: int = 50,
    ) -> list[dict]:
        """Возвращает сохранённые связки и креативы с фильтрацией по проекту/workspace/нише/периоду."""
        clauses: list[str] = []
        params: list[Any] = []
        if project_id:
            clauses.append("project_id=?")
            params.append(project_id)
        if workspace_id:
            clauses.append("workspace_id=?")
            params.append(workspace_id)
        if niche:
            clauses.append("LOWER(COALESCE(niche, ''))=LOWER(?)")
            params.append(niche.strip())
        if period_from:
            clauses.append("period_from >= ?")
            params.append(period_from)
        if period_to:
            clauses.append("period_to <= ?")
            params.append(period_to)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(max(1, min(int(limit), 500)))
        rows = self._query(
            f"SELECT * FROM creative_playbooks {where} ORDER BY period_to DESC, score DESC, id DESC LIMIT ?",
            tuple(params),
        )
        out: list[dict] = []
        for r in rows:
            d = dict(r)
            d.pop("raw_json", None)
            out.append(d)
        return out
