"""Запись строк РНП в Google Sheets (upsert по дате) и чтение агрегатов.

Правила безопасности для существующих таблиц:
* работаем только с одним листом (sheet_tab_name, по умолчанию «РНП»);
* колонки ищем по заголовкам в 1-й строке, недостающие дописываем справа;
* пишем только в «свои» ячейки — чужие колонки, формулы и другие листы не трогаем.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from datetime import date, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Any, Protocol

from app.config import Project, Settings

log = logging.getLogger(__name__)

# (ключ поля, заголовок колонки в листе)
RNP_COLUMNS: list[tuple[str, str]] = [
    ("date", "Дата"),
    ("spend", "Расход"),
    ("impressions", "Показы"),
    ("clicks", "Клики"),
    ("ctr", "CTR, %"),
    ("leads", "Лиды"),
    ("cpl", "CPL"),
    ("crm_records", "Записи/сделки (CRM)"),
    ("sales", "Продажи/оплаты (CRM)"),
    ("revenue", "Выручка"),
    ("conversion_rate", "Конверсия лид→продажа, %"),
    ("roas", "ROAS"),
    ("active_campaigns", "Активные кампании"),
    ("disapproved_ads", "Отклонённые объявления"),
    ("updated_at", "Обновлено"),
]
FIELD_BY_HEADER = {h.strip().lower(): k for k, h in RNP_COLUMNS}

# Лист «Лиды» (отдельная вкладка; лист РНП модуль лидов не трогает)
LEAD_COLUMNS: list[tuple[str, str]] = [
    ("created_at", "Дата/время"),
    ("name", "Имя"),
    ("phone", "Телефон"),
    ("source", "Источник"),
    ("utm_source", "UTM Source"),
    ("utm_medium", "UTM Medium"),
    ("utm_campaign", "UTM Campaign"),
    ("utm_content", "UTM Content"),
    ("utm_term", "UTM Term"),
    ("fbclid", "fbclid"),
    ("comment", "Комментарий"),
    ("external_id", "External ID"),
]
NUMERIC_FIELDS = {k for k, _ in RNP_COLUMNS} - {"date", "updated_at"}


# ------------------------------------------------------------------ helpers

def parse_sheet_date(value: Any) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, (int, float)) and 20000 < value < 80000:  # serial number Google Sheets
        return date(1899, 12, 30) + timedelta(days=int(value))
    s = str(value).strip()
    for fmt in ("%Y-%m-%d", "%d.%m.%Y", "%d.%m.%y", "%d/%m/%Y", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def parse_number(value: Any) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    s = re.sub(r"[\s\u00a0₽$€%]|руб\.?", "", str(value)).replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def col_letter(col: int) -> str:
    letters = ""
    while col:
        col, rem = divmod(col - 1, 26)
        letters = chr(65 + rem) + letters
    return letters


def build_rnp_row(day: date, meta, crm, status, now: datetime) -> dict[str, Any]:
    """meta: MetaDaily, crm: CrmDaily | None, status: MetaAccountStatus | None.

    Если crm/status = None, соответствующих ключей в строке НЕТ — upsert не трогает эти ячейки
    (сбой CRM не затирает ранее записанную выручку, а пересинк старых дней — снимок статусов).
    """
    spend = round(meta.spend, 2)
    leads = meta.leads
    row: dict[str, Any] = {
        "date": day.isoformat(),
        "spend": spend,
        "impressions": meta.impressions,
        "clicks": meta.clicks,
        "ctr": meta.ctr,
        "leads": leads,
        "cpl": round(spend / leads, 2) if leads else None,
        "updated_at": now.strftime("%Y-%m-%d %H:%M:%S"),
    }
    if crm is not None:
        row.update(
            crm_records=crm.records,
            sales=crm.paid,
            revenue=crm.revenue,
            conversion_rate=round(crm.paid / leads * 100, 2) if leads else None,
            roas=round(crm.revenue / spend, 2) if spend else None,
        )
    if status is not None:
        row.update(active_campaigns=status.active_campaigns, disapproved_ads=len(status.disapproved_ads))
    return row


# ------------------------------------------------------------------ backends

class SheetBackend(Protocol):
    def get_values(self) -> list[list[Any]]: ...

    def write_cells(self, cells: list[tuple[int, int, Any]], raw: bool = False) -> None:
        """cells: (row, col, value), нумерация с 1. raw=True — значения пишутся как есть, без разбора
        (обязательно для данных из интернета: «=…» не станет формулой, «+7…» не станет числом)."""
        ...


class MockSheetBackend:
    """Лист в локальном JSON-файле — повторяет семантику Google Sheets для MOCK_MODE."""

    def __init__(self, path: Path):
        self.path = path
        self.is_new = not path.exists()
        if self.is_new:
            path.parent.mkdir(parents=True, exist_ok=True)
            self._save([])

    def _load(self) -> list[list[Any]]:
        return json.loads(self.path.read_text(encoding="utf-8")).get("rows", [])

    def _save(self, rows: list[list[Any]]) -> None:
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"rows": rows}, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, self.path)

    def get_values(self) -> list[list[Any]]:
        return self._load()

    def write_cells(self, cells: list[tuple[int, int, Any]], raw: bool = False) -> None:
        rows = self._load()
        for r, c, v in cells:
            while len(rows) < r:
                rows.append([])
            row = rows[r - 1]
            while len(row) < c:
                row.append("")
            row[c - 1] = v
        self._save(rows)


@lru_cache(maxsize=2)
def _gspread_client(sa_file: str | None, sa_json: str | None):
    import gspread

    # BackOffHTTPClient повторяет запросы при 429/5xx (лимит Sheets API — 60 запросов/мин)
    if sa_json:
        return gspread.service_account_from_dict(json.loads(sa_json), http_client=gspread.BackOffHTTPClient)
    if sa_file:
        return gspread.service_account(filename=sa_file, http_client=gspread.BackOffHTTPClient)
    raise RuntimeError("Не задан GOOGLE_SERVICE_ACCOUNT_FILE или GOOGLE_SERVICE_ACCOUNT_JSON")


class GoogleSheetBackend:
    def __init__(self, settings: Settings, sheet_id: str, tab: str):
        import gspread

        gc = _gspread_client(settings.google_service_account_file, settings.google_service_account_json)
        spreadsheet = gc.open_by_key(sheet_id)
        try:
            self.ws = spreadsheet.worksheet(tab)
        except gspread.WorksheetNotFound:
            log.info("Лист '%s' не найден — создаю новый (остальные листы не трогаю)", tab)
            self.ws = spreadsheet.add_worksheet(title=tab, rows=1000, cols=len(RNP_COLUMNS) + 5)

    def get_values(self) -> list[list[Any]]:
        # UNFORMATTED + SERIAL_NUMBER: числа без локального форматирования, даты как serial —
        # так поиск по дате не зависит от локали таблицы.
        return self.ws.get_all_values(
            value_render_option="UNFORMATTED_VALUE",
            date_time_render_option="SERIAL_NUMBER",
        )

    def write_cells(self, cells: list[tuple[int, int, Any]], raw: bool = False) -> None:
        if not cells:
            return
        max_row = max(r for r, _, _ in cells)
        max_col = max(c for _, c, _ in cells)
        if max_row > self.ws.row_count:
            self.ws.add_rows(max_row - self.ws.row_count + 100)
        if max_col > self.ws.col_count:
            self.ws.add_cols(max_col - self.ws.col_count)
        data = [{"range": f"{col_letter(c)}{r}", "values": [[v]]} for r, c, v in cells]
        self.ws.batch_update(data, value_input_option="RAW" if raw else "USER_ENTERED")


async def open_sheet(settings: Settings, project: Project, tab: str, seed_rnp: bool = False) -> SheetBackend:
    """Открывает вкладку таблицы проекта (в MOCK_MODE — локальный JSON)."""
    if settings.mock_mode:
        safe_tab = re.sub(r"[^\w-]+", "_", tab)
        backend = MockSheetBackend(Path(settings.mock_data_dir) / "sheets" / f"{project.project_id}__{safe_tab}.json")
        if backend.is_new and seed_rnp:
            from app.mock_data import seed_mock_sheet

            seed_mock_sheet(backend, project, settings)
        return backend
    if not project.google_sheet_id:
        raise ValueError("не задан google_sheet_id")
    return await asyncio.to_thread(GoogleSheetBackend, settings, project.google_sheet_id, tab)


async def open_rnp_sheet(settings: Settings, project: Project) -> SheetBackend:
    return await open_sheet(settings, project, project.sheet_tab_name, seed_rnp=True)


# ------------------------------------------------------------------ upsert / read

def _header_map(
    values: list[list[Any]], columns: list[tuple[str, str]] = RNP_COLUMNS
) -> tuple[dict[str, int], list[tuple[int, int, Any]]]:
    """Возвращает {field: col} и ячейки заголовков, которые нужно дописать."""
    by_header = {h.strip().lower(): k for k, h in columns}
    header = values[0] if values else []
    mapping: dict[str, int] = {}
    for idx, cell in enumerate(header, start=1):
        key = by_header.get(str(cell).strip().lower())
        if key and key not in mapping:
            mapping[key] = idx
    last_used = max((i for i, c in enumerate(header, start=1) if str(c).strip()), default=0)
    new_cells = []
    for key, title in columns:
        if key not in mapping:
            last_used += 1
            mapping[key] = last_used
            new_cells.append((1, last_used, title))
    return mapping, new_cells


def _cell(r: list[Any], col: int) -> Any:
    return r[col - 1] if len(r) >= col else ""


def upsert_rnp_rows(backend: SheetBackend, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Идемпотентная запись нескольких дней за одно чтение и одну запись.

    * строка с той же датой обновляется (если дублей несколько — последняя);
    * новая дата пишется в первую строку ниже последней даты, где ВСЕ наши колонки пусты —
      так не затирается, например, строка «Итого» с формулами под данными;
    * пишутся только ключи, присутствующие в row (None → пустая ячейка).
    """
    values = backend.get_values()
    mapping, cells = _header_map(values)
    date_col = mapping["date"]
    our_cols = [mapping[k] for k, _ in RNP_COLUMNS]

    by_date: dict[date, int] = {}
    last_date_row = 1
    for r_idx, r in enumerate(values[1:], start=2):
        d = parse_sheet_date(_cell(r, date_col))
        if d is not None:
            by_date[d] = r_idx
            last_date_row = r_idx

    def is_free(r_idx: int) -> bool:
        if r_idx > len(values):
            return True
        return all(str(_cell(values[r_idx - 1], c)).strip() == "" for c in our_cols)

    used: set[int] = set()
    next_free = last_date_row + 1
    results = []
    for row in sorted(rows, key=lambda x: str(x["date"])):
        target = parse_sheet_date(row["date"])
        if target is None:
            raise ValueError(f"некорректная дата строки: {row['date']!r}")
        found = by_date.get(target)
        if found:
            r_idx = found
        else:
            while not is_free(next_free) or next_free in used:
                next_free += 1
            r_idx = next_free
            by_date[target] = r_idx
        used.add(r_idx)
        for key, _ in RNP_COLUMNS:
            if key in row:
                value = row[key]
                cells.append((r_idx, mapping[key], "" if value is None else value))
        results.append({"date": target.isoformat(), "action": "updated" if found else "inserted", "row": r_idx})
    backend.write_cells(cells)
    return results


def upsert_rnp_row(backend: SheetBackend, row: dict[str, Any]) -> dict[str, Any]:
    res = upsert_rnp_rows(backend, [row])[0]
    return {"action": res["action"], "row": res["row"]}


def read_rnp_rows(backend: SheetBackend) -> dict[date, dict[str, Any]]:
    values = backend.get_values()
    if not values:
        return {}
    mapping, _ = _header_map(values)
    header_known = {k for k in mapping if k in {FIELD_BY_HEADER.get(str(c).strip().lower()) for c in values[0]}}
    if "date" not in header_known:
        return {}
    result: dict[date, dict[str, Any]] = {}
    for r in values[1:]:
        cell = r[mapping["date"] - 1] if len(r) >= mapping["date"] else ""
        d = parse_sheet_date(cell)
        if d is None:
            continue
        item: dict[str, Any] = {"date": d}
        for key in NUMERIC_FIELDS & header_known:
            col = mapping[key]
            item[key] = parse_number(r[col - 1]) if len(r) >= col else None
        result[d] = item
    return result


def append_lead_row(backend: SheetBackend, lead: dict[str, Any]) -> int:
    """Дописывает лид в первую строку ниже последней заполненной (по нашим колонкам).

    Пишется в режиме RAW: данные приходят из интернета, поэтому «=HYPERLINK(…)» останется текстом,
    а «+7 999…» не превратится в число. Вызывать под блокировкой: чтение и запись не атомарны.
    Возвращает номер строки.
    """
    values = backend.get_values()
    mapping, cells = _header_map(values, LEAD_COLUMNS)
    our_cols = [mapping[k] for k, _ in LEAD_COLUMNS]
    last = 1
    for r_idx, r in enumerate(values[1:], start=2):
        if any(str(_cell(r, c)).strip() for c in our_cols):
            last = r_idx
    target = last + 1
    for key, _ in LEAD_COLUMNS:
        value = lead.get(key)
        cells.append((target, mapping[key], "" if value is None else str(value)))
    backend.write_cells(cells, raw=True)
    return target
