"""Задача check_alerts: правила алертов по каждому проекту + антиспам + отправка в Telegram."""
from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx

from app.collectors.meta import MetaAPIError, get_meta_client
from app.config import Project, Settings, select_projects
from app.notifier import send_message
from app.storage import Storage

log = logging.getLogger(__name__)

CRITICAL, WARNING = "critical", "warning"


@dataclass
class Alert:
    alert_type: str
    severity: str
    text: str
    fingerprint: str = ""  # меняется → алерт отправляется сразу, без ожидания cooldown


def _fp(*parts) -> str:
    return hashlib.sha1("|".join(str(p) for p in parts).encode()).hexdigest()[:12]


def _fmt(value: float | None, currency: str = "") -> str:
    if value is None:
        return "—"
    s = f"{value:,.2f}".replace(",", " ").replace(".00", "")
    return f"{s} {currency}".strip()


async def evaluate_project(project: Project, settings: Settings, http: httpx.AsyncClient) -> list[Alert]:
    meta = get_meta_client(project, settings, http)
    acc = project.meta_ad_account_id or ""
    rules = project.alert_rules
    cur = project.currency
    alerts: list[Alert] = []

    status = await meta.account_status(acc)
    cur = status.currency or cur
    tz = ZoneInfo(status.timezone_name) if status.timezone_name else settings.tz
    now = datetime.now(tz)

    # 1. Блокировка / проблемы кабинета
    if status.account_status in (2, 101):
        alerts.append(Alert("account_disabled", CRITICAL,
                            f"⛔️ Рекламный кабинет ЗАБЛОКИРОВАН/закрыт (статус {status.status_name}, "
                            f"disable_reason={status.disable_reason}).", _fp(status.account_status)))
    elif status.account_status == 3:
        alerts.append(Alert("account_unsettled", CRITICAL,
                            "⛔️ Кабинет в статусе UNSETTLED — проблема с оплатой, показы остановлены."))
    elif status.account_status in (7, 8, 9, 100):
        alerts.append(Alert("account_status", WARNING,
                            f"⚠️ Статус кабинета: {status.status_name}.", _fp(status.account_status)))

    # 2. Бюджет (лимит расходов кабинета)
    remaining = status.remaining_budget
    if remaining is not None:
        if remaining <= 0:
            alerts.append(Alert("budget_exhausted", CRITICAL,
                                f"⛔️ Бюджет кабинета исчерпан: потрачено {_fmt(status.amount_spent, cur)} "
                                f"из лимита {_fmt(status.spend_cap, cur)}."))
        else:
            ratio = remaining / status.spend_cap if status.spend_cap else None
            low_abs = rules.low_budget_amount is not None and remaining <= rules.low_budget_amount
            low_ratio = rules.min_balance_ratio is not None and ratio is not None and ratio <= rules.min_balance_ratio
            if low_abs or low_ratio:
                alerts.append(Alert("low_budget", WARNING,
                                    f"💸 Бюджет на исходе: осталось {_fmt(remaining, cur)} "
                                    f"из лимита {_fmt(status.spend_cap, cur)}."))

    # 3. Отклонённые объявления
    if status.disapproved_ads:
        ids = sorted(a["id"] for a in status.disapproved_ads)
        lines = "\n".join(f"  • {a['name']} ({a.get('campaign') or '—'})" for a in status.disapproved_ads[:10])
        more = f"\n  …и ещё {len(ids) - 10}" if len(ids) > 10 else ""
        alerts.append(Alert("ads_disapproved", WARNING,
                            f"🚫 Отклонённые объявления: {len(ids)}\n{lines}{more}", _fp(*ids)))

    # 4. CPL за сегодня выше порога
    if rules.max_cpl:
        today = await meta.daily_insights(acc, now.date(), project.lead_action_types)
        if today.leads and today.spend >= rules.min_spend and today.spend / today.leads > rules.max_cpl:
            alerts.append(Alert("high_cpl", WARNING,
                                f"📈 CPL сегодня {_fmt(today.spend / today.leads, cur)} > порога "
                                f"{_fmt(rules.max_cpl, cur)} (расход {_fmt(today.spend, cur)}, лидов {today.leads})."))

    # 5. Нет лидов N часов при активном расходе
    if rules.no_leads_hours:
        window_start = (now - timedelta(hours=rules.no_leads_hours)).replace(minute=0, second=0, microsecond=0)
        buckets = await meta.hourly_activity(acc, window_start.date(), now.date(), project.lead_action_types, tz)
        window = [b for b in buckets if b.start >= window_start]
        spend = sum(b.spend for b in window)
        leads = sum(b.leads for b in window)
        if leads == 0 and spend > max(rules.min_spend, 0):
            alerts.append(Alert("no_leads", WARNING,
                                f"🕳 Нет лидов {rules.no_leads_hours} ч при расходе {_fmt(spend, cur)} за этот период."))
    return alerts


def _cooldown(alert: Alert, project: Project, settings: Settings) -> float:
    if alert.severity == CRITICAL:
        return settings.alert_critical_cooldown_hours
    return project.alert_rules.cooldown_hours or settings.alert_cooldown_hours


def format_message(project: Project, alerts: list[Alert]) -> str:
    critical = any(a.severity == CRITICAL for a in alerts)
    head = "🚨 КРИТИЧНО" if critical else "⚠️ Алерт"
    when = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    body = "\n\n".join(a.text for a in alerts)
    return f"{head} | {project.name}\n{when}\n\n{body}"


async def check_project(project: Project, settings: Settings, storage: Storage, http: httpx.AsyncClient) -> dict:
    try:
        alerts = await evaluate_project(project, settings, http)
    except MetaAPIError as e:
        # протухший токен / нет доступа к кабинету — тоже повод написать
        alerts = [Alert("meta_api_error", WARNING, f"❗️ Ошибка Meta API: {e}", _fp(e.code, e.subcode))]

    fresh, suppressed = [], []
    for a in alerts:
        if storage.alert_sent_recently(project.project_id, a.alert_type, a.fingerprint, _cooldown(a, project, settings)):
            suppressed.append(a.alert_type)
        else:
            fresh.append(a)

    status = "nothing_to_send"
    if fresh:
        text = format_message(project, fresh)
        status = await send_message(settings, storage, http, project.chat_id(settings), text, "alert", project.project_id)
        if status != "dry_run":  # в dry_run не блокируем будущие реальные отправки
            for a in fresh:
                storage.record_alert(project.project_id, a.alert_type, a.fingerprint, a.severity, a.text,
                                     _cooldown(a, project, settings))
    return {
        "detected": [a.alert_type for a in alerts],
        "sent": [a.alert_type for a in fresh],
        "suppressed_duplicates": suppressed,
        "delivery": status,
    }


async def check_alerts(
    settings: Settings, storage: Storage, http: httpx.AsyncClient, project_id: str | None = None
) -> dict:
    results, errors = {}, {}
    for project in select_projects(settings, project_id):
        try:
            results[project.project_id] = await check_project(project, settings, storage, http)
        except Exception as e:
            log.exception("check_alerts: ошибка проекта %s", project.project_id)
            errors[project.project_id] = f"{type(e).__name__}: {e}"
    return {"projects": results, "errors": errors}
