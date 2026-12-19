"""Задача weekly_report: 7 дней vs предыдущие 7 дней из листа «РНП» → LLM → черновик в Telegram."""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import date, datetime, timedelta

import httpx

from app.config import Project, Settings, select_projects
from app.notifier import send_message
from app.sheets import open_rnp_sheet, read_rnp_rows
from app.storage import Storage

log = logging.getLogger(__name__)

SUM_FIELDS = ["spend", "impressions", "clicks", "leads", "crm_records", "sales", "revenue"]

SYSTEM_PROMPT = """Ты — аналитик performance-маркетинга в агентстве Cool Traffic. Ты готовишь ЧЕРНОВИК еженедельного \
отчёта для таргетолога; таргетолог проверит его и перешлёт клиенту.

Жёсткие правила:
1. Используй ТОЛЬКО цифры и факты из JSON пользователя. Ничего не выдумывай и не округляй до других значений.
2. Во входных данных НЕТ информации о креативах, аудиториях, плейсментах, ставках, сезонности и конкурентах. \
Не делай утверждений о них — максимум задай вопрос таргетологу.
3. Процент динамики бери из поля delta_pct, не пересчитывай. Если значение null — пиши «нет данных для сравнения».
4. Если в data_quality есть замечания (пропущенные дни, нет данных CRM) — обязательно упомяни их.
5. Формат — обычный текст для Telegram: без Markdown-разметки (никаких **, #, таблиц), можно эмодзи-маркеры \
и списки с «•». Объём — до 1500 символов. Язык — русский.

Структура ответа строго из трёх блоков:
1) Сводка цифр — расход, лиды, CPL, продажи, выручка, ROAS за неделю с динамикой к прошлой неделе.
2) Что выросло / просело — 3–5 самых заметных изменений, только по данным.
3) Гипотезы и вопросы для таргетолога — 2–3 пункта, сформулированные как гипотезы для проверки или вопросы, \
а не как факты."""


def _sum(rows: list[dict], field: str) -> float | None:
    vals = [r.get(field) for r in rows if r.get(field) is not None]
    return round(sum(vals), 2) if vals else None


def _div(a: float | None, b: float | None, mult: float = 1.0) -> float | None:
    if a is None or not b:
        return None
    return round(a / b * mult, 2)


def aggregate(rows: list[dict]) -> dict[str, float | None]:
    t = {f: _sum(rows, f) for f in SUM_FIELDS}
    t["cpl"] = _div(t["spend"], t["leads"])
    t["ctr_pct"] = _div(t["clicks"], t["impressions"], 100)
    t["conversion_rate_pct"] = _div(t["sales"], t["leads"], 100)
    t["cost_per_sale"] = _div(t["spend"], t["sales"])
    t["roas"] = _div(t["revenue"], t["spend"])
    return t


def delta_pct(cur: float | None, prev: float | None) -> float | None:
    if cur is None or prev is None or prev == 0:
        return None
    return round((cur - prev) / abs(prev) * 100, 1)


def build_facts(project: Project, rows_by_date: dict[date, dict], end: date) -> dict:
    cur_days = [end - timedelta(days=i) for i in range(6, -1, -1)]
    prev_days = [d - timedelta(days=7) for d in cur_days]
    cur_rows = [rows_by_date[d] for d in cur_days if d in rows_by_date]
    prev_rows = [rows_by_date[d] for d in prev_days if d in rows_by_date]
    cur, prev = aggregate(cur_rows), aggregate(prev_rows)

    quality = []
    if len(cur_rows) < 7:
        missing = [d.isoformat() for d in cur_days if d not in rows_by_date]
        quality.append(f"Текущая неделя: нет данных за {len(missing)} дн. ({', '.join(missing)})")
    if len(prev_rows) < 7:
        quality.append(f"Прошлая неделя: данные только за {len(prev_rows)} из 7 дней — сравнение неточное")
    if cur["revenue"] is None and cur_rows:
        quality.append("Нет данных CRM (продажи/выручка) за текущую неделю")

    return {
        "project": project.name,
        "currency": project.currency,
        "period_current": {"from": cur_days[0].isoformat(), "to": cur_days[-1].isoformat(), "days_with_data": len(cur_rows)},
        "period_previous": {"from": prev_days[0].isoformat(), "to": prev_days[-1].isoformat(), "days_with_data": len(prev_rows)},
        "metrics": {
            k: {"current": cur[k], "previous": prev[k], "delta_pct": delta_pct(cur[k], prev[k])} for k in cur
        },
        "daily_current": [
            {
                "date": r["date"].isoformat(),
                "spend": r.get("spend"),
                "leads": r.get("leads"),
                "cpl": r.get("cpl"),
                "sales": r.get("sales"),
                "revenue": r.get("revenue"),
            }
            for r in cur_rows
        ],
        "data_quality": quality,
    }


# ------------------------------------------------------------------ тексты

METRIC_LABELS = {
    "spend": "Расход", "leads": "Лиды", "cpl": "CPL", "sales": "Продажи", "revenue": "Выручка",
    "roas": "ROAS", "conversion_rate_pct": "Конверсия лид→продажа, %", "ctr_pct": "CTR, %",
}


def _n(v: float | None) -> str:
    if v is None:
        return "нет данных"
    return f"{v:,.2f}".replace(",", " ").replace(".00", "")


def _d(v: float | None) -> str:
    return "н/д" if v is None else f"{v:+.1f}%"


def render_fallback_report(facts: dict, note: str) -> str:
    """Шаблонный отчёт без LLM: используется в MOCK_MODE, а также если LLM не настроен/упал."""
    m = facts["metrics"]
    lines = ["1) Сводка цифр"]
    for key, label in METRIC_LABELS.items():
        lines.append(f"• {label}: {_n(m[key]['current'])} (прошл. {_n(m[key]['previous'])}, {_d(m[key]['delta_pct'])})")
    changes = sorted(
        ((k, m[k]["delta_pct"]) for k in METRIC_LABELS if m[k]["delta_pct"] is not None),
        key=lambda kv: abs(kv[1]), reverse=True,
    )[:4]
    lines.append("\n2) Что выросло / просело")
    lines += [f"• {METRIC_LABELS[k]}: {'↑' if v > 0 else '↓'} {_d(v)}" for k, v in changes] or ["• нет данных для сравнения"]
    lines.append("\n3) Гипотезы и вопросы для таргетолога")
    lines.append("• Какие изменения в кампаниях были на неделе и совпадают ли они с динамикой CPL?")
    lines.append("• Совпадает ли динамика продаж в CRM с качеством лидов — что говорит отдел продаж клиента?")
    if facts["data_quality"]:
        lines.append("\n⚠️ Качество данных: " + "; ".join(facts["data_quality"]))
    lines.append(f"\n({note})")
    return "\n".join(lines)


async def generate_text(facts: dict, settings: Settings) -> tuple[str, str]:
    """Возвращает (текст, источник: llm | mock | fallback)."""
    if settings.mock_mode:
        return render_fallback_report(facts, "MOCK_MODE: шаблонный текст вместо LLM"), "mock"
    if not settings.llm_api_key:
        return render_fallback_report(facts, "LLM не настроен (LLM_API_KEY) — шаблонный текст"), "fallback"

    from openai import AsyncOpenAI

    client = AsyncOpenAI(api_key=settings.llm_api_key, base_url=settings.llm_base_url or None, timeout=90)
    kwargs = {}
    if settings.llm_temperature is not None:
        kwargs["temperature"] = settings.llm_temperature
    try:
        resp = await client.chat.completions.create(
            model=settings.llm_model,
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": "Данные недели (JSON):\n" + json.dumps(facts, ensure_ascii=False, indent=1)},
            ],
            **kwargs,
        )
        text = (resp.choices[0].message.content or "").strip()
        if not text:
            raise ValueError("пустой ответ LLM")
        return text, "llm"
    except Exception as e:
        log.exception("LLM недоступна — отправляю шаблонный отчёт")
        return render_fallback_report(facts, f"LLM недоступна ({type(e).__name__}) — шаблонный текст"), "fallback"


async def report_project(
    project: Project, end: date, settings: Settings, storage: Storage, http: httpx.AsyncClient
) -> dict:
    backend = await open_rnp_sheet(settings, project)
    rows = await asyncio.to_thread(read_rnp_rows, backend)
    facts = build_facts(project, rows, end)
    if facts["period_current"]["days_with_data"] == 0:
        raise ValueError(f"в листе «{project.sheet_tab_name}» нет данных за {facts['period_current']}")

    body, source = await generate_text(facts, settings)
    p = facts["period_current"]
    header = (
        f"📊 ЧЕРНОВИК недельного отчёта — {project.name}\n"
        f"Период: {p['from']} — {p['to']} (сравнение с {facts['period_previous']['from']} — "
        f"{facts['period_previous']['to']})\n"
        f"Проверьте цифры и выводы перед отправкой клиенту.\n\n"
    )
    delivery = await send_message(
        settings, storage, http, project.chat_id(settings), header + body, "report", project.project_id
    )
    return {"facts": facts, "text_source": source, "delivery": delivery, "text": header + body}


async def weekly_report(
    settings: Settings,
    storage: Storage,
    http: httpx.AsyncClient,
    end_date: date | None = None,
    project_id: str | None = None,
) -> dict:
    end = end_date or (datetime.now(settings.tz).date() - timedelta(days=1))
    results, errors, skipped = {}, {}, {}
    for project in select_projects(settings, project_id):
        if not project.features.weekly_report:
            log.info("weekly_report: %s skipped (feature disabled: weekly_report)", project.project_id)
            skipped[project.project_id] = "feature disabled"
            continue
        try:
            results[project.project_id] = await report_project(project, end, settings, storage, http)
        except Exception as e:
            log.exception("weekly_report: ошибка проекта %s", project.project_id)
            errors[project.project_id] = f"{type(e).__name__}: {e}"
    return {"end_date": end.isoformat(), "projects": results, "errors": errors, "skipped": skipped}
