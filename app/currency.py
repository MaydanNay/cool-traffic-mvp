"""Конвертация расходов Meta Ads в тенге (KZT) с кэшированием и fail-closed логикой."""
from __future__ import annotations

import json
import logging
import math
import time
from dataclasses import dataclass
from typing import Any

import httpx

from app.collectors.meta import MetaSource
from app.config import Project, Settings

log = logging.getLogger(__name__)

TARGET_CURRENCY = "KZT"
RATES_CACHE_TTL_SEC = 6 * 3600
ACCOUNT_CURRENCY_CACHE_TTL_SEC = 3600

# Дефолтные курсы исключительно для MOCK_MODE
MOCK_RATES_TO_KZT: dict[str, float] = {
    "KZT": 1.0,
    "RUB": 5.2,
    "USD": 510.0,
    "EUR": 550.0,
}

_rates_url_cache: dict[str, tuple[float, dict[str, float]]] = {}
_account_currency_cache: dict[str, tuple[float, str]] = {}


@dataclass(frozen=True)
class CurrencyResolution:
    """Результат определения курса конвертации из валюты рекламного кабинета в KZT."""

    source_currency: str
    target_currency: str = TARGET_CURRENCY
    rate: float | None = None
    converted: bool = False
    source: str = "missing"
    error: str | None = None


def clear_currency_caches() -> None:
    """Очищает in-memory кэши курсов и валют рекламных кабинетов (для тестов)."""
    _rates_url_cache.clear()
    _account_currency_cache.clear()


def _parse_positive_float(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) and val > 0 else None


def _lookup_env_rate(cur: str, settings: Settings) -> float | None:
    """Ищет курс cur -> KZT в CAPI_CURRENCY_RATES_JSON или USD_TO_KZT/RUB_TO_KZT/EUR_TO_KZT."""
    if settings.currency_rates_json:
        try:
            parsed = json.loads(settings.currency_rates_json)
        except ValueError:
            log.warning("Некорректный JSON в CAPI_CURRENCY_RATES_JSON")
            parsed = None
        if isinstance(parsed, dict):
            normalized = {str(k).strip().upper(): v for k, v in parsed.items()}
            val = _parse_positive_float(normalized.get(cur))
            if val is not None:
                return val

    direct_map = {
        "USD": settings.usd_to_kzt,
        "RUB": settings.rub_to_kzt,
        "EUR": settings.eur_to_kzt,
    }
    return _parse_positive_float(direct_map.get(cur))


async def _fetch_remote_rates(url: str, http: httpx.AsyncClient) -> dict[str, float]:
    """Загружает и кэширует курсы из CURRENCY_RATES_URL (поддержка {rates: {...}} или {...})."""
    now = time.monotonic()
    cached = _rates_url_cache.get(url)
    if cached and (now - cached[0]) < RATES_CACHE_TTL_SEC:
        return cached[1]

    try:
        resp = await http.get(url, timeout=5.0)
        if resp.status_code != 200:
            log.warning("Не удалось получить курсы валют: HTTP %s", resp.status_code)
            return cached[1] if cached else {}
        body = resp.json()
    except Exception as e:
        log.warning("Ошибка запроса курсов валют: %s", type(e).__name__)
        return cached[1] if cached else {}

    raw_rates: Any = body
    if isinstance(body, dict) and isinstance(body.get("rates"), dict):
        raw_rates = body["rates"]
    if not isinstance(raw_rates, dict):
        return cached[1] if cached else {}

    parsed: dict[str, float] = {}
    for k, v in raw_rates.items():
        val = _parse_positive_float(v)
        if val is not None:
            parsed[str(k).strip().upper()] = val

    if parsed:
        _rates_url_cache[url] = (now, parsed)
    return parsed


async def resolve_rate_to_kzt(
    source_currency: str,
    project: Project,
    settings: Settings,
    http: httpx.AsyncClient,
) -> CurrencyResolution:
    """Возвращает курс конвертации source_currency -> KZT.

    В боевом режиме при отсутствии курса не подставляет 1.0 (fail-closed),
    чтобы не смешивать USD/RUB/EUR с KZT.
    """
    cur = (source_currency or TARGET_CURRENCY).strip().upper()
    if cur == TARGET_CURRENCY:
        return CurrencyResolution(
            source_currency=cur,
            rate=1.0,
            converted=True,
            source="identity",
        )

    if project.currency_to_kzt_rate and project.currency_to_kzt_rate > 0:
        return CurrencyResolution(
            source_currency=cur,
            rate=float(project.currency_to_kzt_rate),
            converted=True,
            source="project_config",
        )

    env_rate = _lookup_env_rate(cur, settings)
    if env_rate is not None:
        return CurrencyResolution(
            source_currency=cur,
            rate=env_rate,
            converted=True,
            source="env",
        )

    if settings.currency_rates_url and not settings.mock_mode:
        remote_rates = await _fetch_remote_rates(settings.currency_rates_url, http)
        remote_rate = _parse_positive_float(remote_rates.get(cur))
        if remote_rate is not None:
            return CurrencyResolution(
                source_currency=cur,
                rate=remote_rate,
                converted=True,
                source="remote_url",
            )

    if settings.mock_mode:
        mock_rate = _parse_positive_float(MOCK_RATES_TO_KZT.get(cur))
        if mock_rate is not None:
            return CurrencyResolution(
                source_currency=cur,
                rate=mock_rate,
                converted=True,
                source="mock_default",
            )

    return CurrencyResolution(
        source_currency=cur,
        rate=None,
        converted=False,
        source="missing",
        error=(
            f"Не задан курс конвертации {cur} -> KZT "
            f"(задайте {cur}_TO_KZT, CAPI_CURRENCY_RATES_JSON или currency_to_kzt_rate)"
        ),
    )


async def detect_project_spend_currency(
    project: Project,
    meta: MetaSource,
    settings: Settings,
) -> str:
    """Определяет валюту расходов рекламного кабинета Meta с кэшированием на 1 час."""
    fallback = (project.currency or TARGET_CURRENCY).strip().upper()
    if settings.mock_mode:
        return fallback

    account_id = (project.meta_ad_account_id or "").strip()
    if not account_id:
        return fallback

    now = time.monotonic()
    cached = _account_currency_cache.get(account_id)
    if cached and (now - cached[0]) < ACCOUNT_CURRENCY_CACHE_TTL_SEC:
        return cached[1]

    try:
        status = await meta.account_status(account_id)
        detected = (status.currency or "").strip().upper()
        if detected:
            _account_currency_cache[account_id] = (now, detected)
            return detected
    except Exception as e:
        log.warning(
            "Не удалось определить валюту кабинета %s (%s), fallback=%s",
            account_id,
            type(e).__name__,
            fallback,
        )

    return fallback
