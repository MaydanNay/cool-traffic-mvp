"""Пересчёт расхода рекламных кабинетов в тенге.

Meta отдаёт суммы в валюте кабинета. Курс берём из FX_RATES_KZT, а если валюты там нет —
официальный курс Нацбанка РК на последний день периода. Без курса сумму не показываем:
доллары, подписанные как тенге, хуже, чем явная ошибка.
"""
from __future__ import annotations

import logging
import math
from datetime import date, datetime
from typing import Any
from xml.etree import ElementTree

import httpx

from app.config import Settings

log = logging.getLogger(__name__)

BASE_CURRENCY = "KZT"
NBK_URL = "https://nationalbank.kz/rss/get_rates.cfm"

_nbk_cache: dict[date, dict[str, float]] = {}


class FxError(Exception):
    pass


def parse_manual_rates(raw: str | None) -> dict[str, float]:
    """«USD=520.5, RUB=5.8» → {"USD": 520.5, "RUB": 5.8}. Ошибочные пары пропускаем с записью в лог."""
    rates: dict[str, float] = {}
    for part in (raw or "").split(","):
        if not part.strip():
            continue
        code, _, value = part.partition("=")
        try:
            rate = float(value)
        except ValueError:
            rate = 0.0
        if math.isfinite(rate) and rate > 0 and code.strip():
            rates[code.strip().upper()] = rate
        else:
            log.warning("FX_RATES_KZT: не разобрано значение %r, ожидается USD=520.5", part.strip())
    return rates


def parse_nbk_rates(xml_text: str) -> dict[str, float]:
    rates: dict[str, float] = {}
    for item in ElementTree.fromstring(xml_text).iter("item"):
        code = (item.findtext("title") or "").strip().upper()
        try:
            rate = float(item.findtext("description") or 0) / float(item.findtext("quant") or 1)
        except (ValueError, ZeroDivisionError):
            continue
        if code and math.isfinite(rate) and rate > 0:
            rates[code] = rate
    return rates


async def rate_to_kzt(
    settings: Settings, http: httpx.AsyncClient, currency: str, on_date: date
) -> dict[str, Any]:
    """Возвращает {"currency", "rate", "date", "source"} или бросает FxError."""
    code = (currency or "").strip().upper()
    if not code:
        raise FxError("Meta не вернула валюту кабинета")
    if code == BASE_CURRENCY:
        return {"currency": code, "rate": 1.0, "date": None, "source": "base"}

    manual = parse_manual_rates(settings.fx_rates_kzt)
    if code in manual:
        return {"currency": code, "rate": manual[code], "date": None, "source": "manual"}

    day = min(on_date, datetime.now(settings.tz).date())
    if day not in _nbk_cache:
        try:
            resp = await http.get(NBK_URL, params={"fdate": day.strftime("%d.%m.%Y")}, timeout=15)
            resp.raise_for_status()
            rates = parse_nbk_rates(resp.text)
        except (httpx.HTTPError, ElementTree.ParseError) as e:
            raise FxError(f"Нет курса {code} к тенге: Нацбанк не ответил ({type(e).__name__})") from e
        if not rates:
            raise FxError(f"Нет курса {code} к тенге: Нацбанк вернул пустой список")
        _nbk_cache[day] = rates
    rate = _nbk_cache[day].get(code)
    if not rate:
        raise FxError(f"Нет курса {code} к тенге: добавьте его в FX_RATES_KZT")
    return {"currency": code, "rate": rate, "date": day.isoformat(), "source": "nbk"}
