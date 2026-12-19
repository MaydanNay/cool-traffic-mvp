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
    """meta: MetaDaily, crm: CrmDaily | None, status: MetaAccountStatus | None."""
    spend = round(meta.spend, 2)
    leads = meta.leads
    sales = crm.paid if crm else None
    revenue = crm.revenue if crm else None
    return {
        "date": day.isoformat(),
        "spend": spend,
        "impressions": meta.impressions,
        "clicks": meta.clicks,
        "ctr": meta.ctr,
        "leads": leads,
        "cpl": round(spend / leads, 2) if leads else None,
        "crm_records": crm.records if crm else None,
        "sales": sales,
        "revenue": revenue,
        "conversion_rate": round(sales / leads * 100, 2) if (sales is not None and leads) else None,
        "roas": round(revenue / spend, 2) if (revenue is not None and spend) else None,
        "active_campaigns": status.active_campaigns if status else None,
        "disapproved_ads": len(status.disapproved_ads) if status else None,
        "updated_at": now.strftime("%Y-%m-%d %H:%M:%S"),
    }


# ------------------------------------------------------------------ backends

class SheetBackend(Protocol):
    def get_values(self) -> list[list[Any]]: ...

    def write_cells(self, cells: list[tuple[int, int, Any]]) -> None:
        """cells: (row, col, value), нумерация с 1."""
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

    def write_cells(self, cells: list[tuple[int, int, Any]]) -> None:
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

    if sa_json:
        return gspread.service_account_from_dict(json.loads(sa_json))
    if sa_file:
        return gspread.service_account(filename=sa_file)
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

    def write_cells(self, cells: list[tuple[int, int, Any]]) -> None:
        if not cells:
            return
        max_row = max(r for r, _, _ in cells)
        max_col = max(c for _, c, _ in cells)
        if max_row > self.ws.row_count:
            self.ws.add_rows(max_row - self.ws.row_count + 100)
        if max_col > self.ws.col_count:
            self.ws.add_cols(max_col - self.ws.col_count)
        data = [{"range": f"{col_letter(c)}{r}", "values": [[v]]} for r, c, v in cells]
        self.ws.batch_update(data, value_input_option="USER_ENTERED")


async def open_rnp_sheet(settings: Settings, project: Project) -> SheetBackend:
    if settings.mock_mode:
        safe_tab = re.sub(r"[^\w-]+", "_", project.sheet_tab_name)
        backend = MockSheetBackend(Path(settings.mock_data_dir) / "sheets" / f"{project.project_id}__{safe_tab}.json")
        if backend.is_new:
            from app.mock_data import seed_mock_sheet

            seed_mock_sheet(backend, project, settings)
        return backend
    if not project.google_sheet_id:
        raise ValueError("не задан google_sheet_id")
    return await asyncio.to_thread(GoogleSheetBackend, settings, project.google_sheet_id, project.sheet_tab_name)


# ------------------------------------------------------------------ upsert / read

def _header_map(values: list[list[Any]]) -> tuple[dict[str, int], list[tuple[int, int, Any]]]:
    """Возвращает {field: col} и ячейки заголовков, которые нужно дописать."""
    header = values[0] if values else []
    mapping: dict[str, int] = {}
    for idx, cell in enumerate(header, start=1):
        key = FIELD_BY_HEADER.get(str(cell).strip().lower())
        if key and key not in mapping:
            mapping[key] = idx
    last_used = max((i for i, c in enumerate(header, start=1) if str(c).strip()), default=0)
    new_cells = []
    for key, title in RNP_COLUMNS:
        if key not in mapping:
            last_used += 1
            mapping[key] = last_used
            new_cells.append((1, last_used, title))
    return mapping, new_cells


def upsert_rnp_row(backend: SheetBackend, row: dict[str, Any]) -> dict[str, Any]:
    """Идемпотентная запись: строка с той же датой обновляется, иначе добавляется после последней даты."""
    target = parse_sheet_date(row["date"])
    values = backend.get_values()
    mapping, cells = _header_map(values)
    date_col = mapping["date"]

    found_row, last_date_row = None, 1
    for r_idx, r in enumerate(values[1:], start=2):
        cell = r[date_col - 1] if len(r) >= date_col else ""
        d = parse_sheet_date(cell)
        if d is None:
            continue
        last_date_row = r_idx
        if d == target:
            found_row = r_idx  # если дублей несколько (руками) — обновляем последний

    target_row = found_row or last_date_row + 1
    for key, _ in RNP_COLUMNS:
        value = row.get(key)
        cells.append((target_row, mapping[key], "" if value is None else value))
    backend.write_cells(cells)
    return {"action": "updated" if found_row else "inserted", "row": target_row}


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
