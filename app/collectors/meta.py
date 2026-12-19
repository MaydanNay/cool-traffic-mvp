"""Meta Marketing API: расход, лиды, статусы кабинета / кампаний / объявлений."""
from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any, Protocol
from zoneinfo import ZoneInfo

import httpx

from app.config import Project, Settings

log = logging.getLogger(__name__)

GRAPH_URL = "https://graph.facebook.com"

# Валюты, в которых Meta отдаёт amount_spent/spend_cap без копеек (offset = 1)
ZERO_DECIMAL_CURRENCIES = {"CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"}

ACCOUNT_STATUS_NAMES = {
    1: "ACTIVE",
    2: "DISABLED",
    3: "UNSETTLED",
    7: "PENDING_RISK_REVIEW",
    8: "PENDING_SETTLEMENT",
    9: "IN_GRACE_PERIOD",
    100: "PENDING_CLOSURE",
    101: "CLOSED",
    201: "ANY_ACTIVE",
    202: "ANY_CLOSED",
}

# Коды ошибок Graph API, при которых имеет смысл повторить запрос (лимиты / временные сбои)
RETRYABLE_CODES = {1, 2, 4, 17, 32, 341, 613, 80000, 80003, 80004}


class MetaAPIError(Exception):
    def __init__(self, message: str, code: int | None = None, subcode: int | None = None):
        super().__init__(message)
        self.code = code
        self.subcode = subcode


@dataclass
class MetaDaily:
    spend: float = 0.0
    impressions: int = 0
    clicks: int = 0
    leads: int = 0

    @property
    def ctr(self) -> float | None:
        return round(self.clicks / self.impressions * 100, 2) if self.impressions else None

    @property
    def cpl(self) -> float | None:
        return round(self.spend / self.leads, 2) if self.leads else None


@dataclass
class MetaAccountStatus:
    account_name: str = ""
    account_status: int = 1
    disable_reason: int | None = None
    currency: str = ""
    timezone_name: str | None = None
    amount_spent: float | None = None
    spend_cap: float | None = None
    active_campaigns: int = 0
    disapproved_ads: list[dict] = field(default_factory=list)
    ads_with_issues: list[dict] = field(default_factory=list)

    @property
    def status_name(self) -> str:
        return ACCOUNT_STATUS_NAMES.get(self.account_status, str(self.account_status))

    @property
    def remaining_budget(self) -> float | None:
        """Остаток лимита расходов кабинета (spend_cap − amount_spent). None, если лимит не задан."""
        if not self.spend_cap or self.amount_spent is None:
            return None
        return round(self.spend_cap - self.amount_spent, 2)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["status_name"] = self.status_name
        d["remaining_budget"] = self.remaining_budget
        return d


@dataclass
class HourBucket:
    start: datetime  # aware, в часовом поясе кабинета
    spend: float
    leads: int


class MetaSource(Protocol):
    async def daily_insights(self, account_id: str, day: date, lead_types: list[str]) -> MetaDaily: ...

    async def daily_range(
        self, account_id: str, since: date, until: date, lead_types: list[str]
    ) -> dict[date, MetaDaily]: ...

    async def account_status(self, account_id: str) -> MetaAccountStatus: ...

    async def hourly_activity(
        self, account_id: str, since: date, until: date, lead_types: list[str], tz: ZoneInfo
    ) -> list[HourBucket]: ...


def extract_leads(actions: list[dict] | None, lead_types: list[str]) -> int:
    """Берём первый тип из списка, который присутствует в actions (типы Meta пересекаются)."""
    by_type = {a.get("action_type"): a.get("value") for a in (actions or [])}
    for t in lead_types:
        if t in by_type:
            try:
                return int(float(by_type[t]))
            except (TypeError, ValueError):
                return 0
    return 0


def _money(raw: Any, currency: str) -> float | None:
    if raw in (None, ""):
        return None
    offset = 1 if currency.upper() in ZERO_DECIMAL_CURRENCIES else 100
    return round(float(raw) / offset, 2)


class MetaClient:
    def __init__(self, token: str, api_version: str, http: httpx.AsyncClient):
        self.token = token
        self.base = f"{GRAPH_URL}/{api_version}"
        self.http = http

    async def _request(self, path_or_url: str, params: dict | None = None) -> dict:
        if path_or_url.startswith("http"):
            url, query = path_or_url, None  # paging.next уже содержит все параметры
        else:
            url = f"{self.base}/{path_or_url}"
            query = {**(params or {}), "access_token": self.token}

        last_error: Exception | None = None
        for attempt in range(4):
            if attempt:
                await asyncio.sleep(min(2 ** attempt, 20))
            try:
                resp = await self.http.get(url, params=query, timeout=60)
            except httpx.TransportError as e:  # сеть
                last_error = MetaAPIError(f"Meta API network error: {type(e).__name__}")
                continue
            try:
                data = resp.json()
            except ValueError:
                data = {}
            if resp.status_code == 200 and "error" not in data:
                return data
            err = data.get("error") or {}
            code, sub = err.get("code"), err.get("error_subcode")
            msg = err.get("error_user_msg") or err.get("message") or f"HTTP {resp.status_code}"
            last_error = MetaAPIError(f"Meta API error {code}/{sub}: {msg}", code, sub)
            if code in RETRYABLE_CODES or resp.status_code >= 500:
                log.warning("Meta API временная ошибка (%s), повтор %s", code, attempt + 1)
                continue
            raise last_error
        raise last_error or MetaAPIError("Meta API: неизвестная ошибка")

    async def _paginate(self, path: str, params: dict, max_pages: int = 20) -> list[dict]:
        data = await self._request(path, params)
        items = list(data.get("data", []))
        pages = 1
        next_url = (data.get("paging") or {}).get("next")
        while next_url and pages < max_pages:
            data = await self._request(next_url)
            items.extend(data.get("data", []))
            next_url = (data.get("paging") or {}).get("next")
            pages += 1
        return items

    async def daily_range(
        self, account_id: str, since: date, until: date, lead_types: list[str]
    ) -> dict[date, MetaDaily]:
        """Статистика по дням за период одним запросом. Дни без показов → нули."""
        rows = await self._paginate(
            f"act_{account_id}/insights",
            {
                "level": "account",
                "fields": "spend,impressions,clicks,actions",
                "time_range": json.dumps({"since": since.isoformat(), "until": until.isoformat()}),
                "time_increment": 1,
                "limit": 100,
            },
        )
        result: dict[date, MetaDaily] = {}
        d = since
        while d <= until:
            result[d] = MetaDaily()
            d += timedelta(days=1)
        for r in rows:
            day = date.fromisoformat(r.get("date_start") or since.isoformat())
            m = result.setdefault(day, MetaDaily())
            m.spend = round(m.spend + float(r.get("spend") or 0), 2)
            m.impressions += int(r.get("impressions") or 0)
            m.clicks += int(r.get("clicks") or 0)
            m.leads += extract_leads(r.get("actions"), lead_types)
        return result

    async def daily_insights(self, account_id: str, day: date, lead_types: list[str]) -> MetaDaily:
        return (await self.daily_range(account_id, day, day, lead_types))[day]

    async def fetch_lead(self, leadgen_id: str) -> dict:
        """Лид из Lead Ads по leadgen_id (нужен токен с правом leads_retrieval на страницу)."""
        return await self._request(
            str(leadgen_id),
            {"fields": "id,created_time,field_data,form_id,ad_id,ad_name,adset_name,campaign_name,is_organic,platform"},
        )

    async def account_status(self, account_id: str) -> MetaAccountStatus:
        info = await self._request(
            f"act_{account_id}",
            {"fields": "name,account_status,disable_reason,currency,timezone_name,amount_spent,spend_cap"},
        )
        currency = info.get("currency") or ""
        ads = await self._paginate(
            f"act_{account_id}/ads",
            {
                "fields": "id,name,effective_status,campaign{name}",
                "effective_status": json.dumps(["DISAPPROVED", "WITH_ISSUES"]),
                "limit": 200,
            },
            max_pages=5,
        )
        campaigns = await self._paginate(
            f"act_{account_id}/campaigns",
            {"fields": "id,name,effective_status", "effective_status": json.dumps(["ACTIVE"]), "limit": 200},
            max_pages=5,
        )

        def short(ad: dict) -> dict:
            return {
                "id": ad.get("id"),
                "name": ad.get("name"),
                "campaign": (ad.get("campaign") or {}).get("name"),
            }

        return MetaAccountStatus(
            account_name=info.get("name", ""),
            account_status=int(info.get("account_status") or 1),
            disable_reason=info.get("disable_reason"),
            currency=currency,
            timezone_name=info.get("timezone_name"),
            amount_spent=_money(info.get("amount_spent"), currency),
            spend_cap=_money(info.get("spend_cap"), currency) or None,
            active_campaigns=len(campaigns),
            disapproved_ads=[short(a) for a in ads if a.get("effective_status") == "DISAPPROVED"],
            ads_with_issues=[short(a) for a in ads if a.get("effective_status") == "WITH_ISSUES"],
        )

    async def hourly_activity(
        self, account_id: str, since: date, until: date, lead_types: list[str], tz: ZoneInfo
    ) -> list[HourBucket]:
        rows = await self._paginate(
            f"act_{account_id}/insights",
            {
                "level": "account",
                "fields": "spend,actions",
                "time_range": json.dumps({"since": since.isoformat(), "until": until.isoformat()}),
                "time_increment": 1,
                "breakdowns": "hourly_stats_aggregated_by_advertiser_time_zone",
                "limit": 500,
            },
        )
        buckets = []
        for r in rows:
            hour_label = r.get("hourly_stats_aggregated_by_advertiser_time_zone") or "00:00:00"
            day = date.fromisoformat(r["date_start"])
            start = datetime.combine(day, time(int(hour_label[:2])), tzinfo=tz)
            buckets.append(
                HourBucket(
                    start=start,
                    spend=float(r.get("spend") or 0),
                    leads=extract_leads(r.get("actions"), lead_types),
                )
            )
        return sorted(buckets, key=lambda b: b.start)


def get_meta_client(project: Project, settings: Settings, http: httpx.AsyncClient) -> MetaSource:
    if settings.mock_mode:
        from app.mock_data import MockMetaClient

        return MockMetaClient(project, settings)
    if not project.meta_ad_account_id:
        raise ValueError("не задан meta_ad_account_id")
    token = project.meta_token(settings)
    if not token:
        raise ValueError("не задан Meta access token (META_ACCESS_TOKEN или meta_access_token)")
    return MetaClient(token, settings.meta_api_version, http)
