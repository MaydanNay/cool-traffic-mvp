"""Meta Marketing API: расход, лиды, статусы кабинета / кампаний / объявлений."""
from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from email.utils import parsedate_to_datetime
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


def _parse_retry_after(headers: httpx.Headers) -> int | None:
    """Извлекает задержку в секундах из Retry-After или заголовков x-app-usage / business usage."""
    raw = headers.get("Retry-After") or headers.get("retry-after")
    if raw:
        text = raw.strip()
        if text.isdigit():
            return max(1, min(int(text), 60))
        try:
            dt = parsedate_to_datetime(text)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            delta = int((dt - datetime.now(timezone.utc)).total_seconds())
            return max(1, min(delta, 60))
        except (TypeError, ValueError, OverflowError, IndexError):
            pass

    for header in (
        "x-app-usage",
        "x-business-use-case-usage",
        "x-ad-account-usage",
    ):
        raw_usage = headers.get(header)
        if not raw_usage:
            continue
        try:
            parsed = json.loads(raw_usage)
        except ValueError:
            continue
        metrics: list[float] = []

        def _walk(node: Any) -> None:
            if isinstance(node, dict):
                for k in ("call_count", "total_time", "total_cputime"):
                    if k in node:
                        try:
                            metrics.append(float(node[k]))
                        except (TypeError, ValueError):
                            pass
                for v in node.values():
                    if isinstance(v, (dict, list)):
                        _walk(v)
            elif isinstance(node, list):
                for item in node:
                    _walk(item)

        _walk(parsed)
        peak = max(metrics, default=0.0)
        if peak >= 95:
            return 15
        if peak >= 85:
            return 5
    return None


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

    async def ad_insights_with_creatives(
        self, account_id: str, since: date, until: date, lead_types: list[str], max_pages: int = 20
    ) -> list[dict[str, Any]]: ...

    async def region_breakdown(
        self, account_id: str, since: date, until: date, lead_types: list[str]
    ) -> list[dict[str, Any]]: ...

    async def account_currency(self, account_id: str) -> str: ...

    async def level_insights(
        self, account_id: str, level: str, since: date, until: date, lead_types: list[str]
    ) -> list[dict[str, Any]]: ...

    async def level_objects(self, account_id: str, level: str, currency: str) -> list[dict[str, Any]]: ...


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
        next_delay: float = 0.0
        for attempt in range(4):
            if attempt:
                await asyncio.sleep(next_delay or min(2 ** attempt, 20))
            try:
                resp = await self.http.get(url, params=query, timeout=60)
            except httpx.TransportError as e:  # сеть
                last_error = MetaAPIError(f"Meta API network error: {type(e).__name__}")
                next_delay = min(2 ** (attempt + 1), 20)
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
            retry_after = _parse_retry_after(resp.headers)
            if resp.status_code == 429 or code in RETRYABLE_CODES or resp.status_code >= 500:
                next_delay = float(retry_after) if retry_after is not None else min(2 ** (attempt + 1), 20)
                log.warning("Meta API временная ошибка (%s, http=%s), повтор %s через %ss",
                            code, resp.status_code, attempt + 1, next_delay)
                continue
            raise last_error
        raise last_error or MetaAPIError("Meta API: неизвестная ошибка")

    async def _paginate(self, path: str, params: dict, max_pages: int = 20, strict: bool = False) -> list[dict]:
        data = await self._request(path, params)
        items = list(data.get("data", []))
        pages = 1
        next_url = (data.get("paging") or {}).get("next")
        while next_url and pages < max_pages:
            data = await self._request(next_url)
            items.extend(data.get("data", []))
            next_url = (data.get("paging") or {}).get("next")
            pages += 1
        if next_url and strict:
            raise MetaAPIError(f"Meta API: слишком много данных, получено только {len(items)} строк. Выберите период короче")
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

    async def ad_insights_with_creatives(
        self, account_id: str, since: date, until: date, lead_types: list[str], max_pages: int = 20
    ) -> list[dict[str, Any]]:
        """Выгружает статистику на уровне объявлений (level=ad) и обогащает креативами и таргетингом."""
        insight_rows = await self._paginate(
            f"act_{account_id}/insights",
            {
                "level": "ad",
                "fields": (
                    "ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,"
                    "spend,impressions,clicks,ctr,actions,date_start,date_stop"
                ),
                "time_range": json.dumps({"since": since.isoformat(), "until": until.isoformat()}),
                "limit": 100,
            },
            max_pages=max_pages,
        )
        ad_ids = list({str(r["ad_id"]) for r in insight_rows if r.get("ad_id")})
        ads_rows: list[dict[str, Any]] = []
        for i in range(0, len(ad_ids), 50):
            batch = ad_ids[i : i + 50]
            ads_rows.extend(
                await self._paginate(
                    f"act_{account_id}/ads",
                    {
                        "fields": (
                            "id,name,adset{id,name,targeting},campaign{id,name},"
                            "creative{id,name,title,body,object_story_spec,thumbnail_url,image_url}"
                        ),
                        "filtering": json.dumps([{"field": "id", "operator": "IN", "value": batch}]),
                        "limit": 100,
                    },
                    max_pages=max_pages,
                )
            )
        ads_by_id = {str(a.get("id")): a for a in ads_rows if a.get("id")}

        result: list[dict[str, Any]] = []
        for row in insight_rows:
            ad_id = str(row.get("ad_id") or "")
            if not ad_id:
                continue
            ad_meta = ads_by_id.get(ad_id) or {}
            creative = ad_meta.get("creative") or {}
            story_spec = creative.get("object_story_spec") or {}
            link_data = story_spec.get("link_data") or {}
            video_data = story_spec.get("video_data") or {}

            copy_text = (
                creative.get("body")
                or link_data.get("message")
                or video_data.get("message")
                or ""
            )
            offer = (
                creative.get("title")
                or link_data.get("name")
                or video_data.get("title")
                or creative.get("name")
                or ""
            )
            preview_url = (
                creative.get("image_url")
                or creative.get("thumbnail_url")
                or link_data.get("picture")
                or video_data.get("image_url")
                or ""
            )
            targeting = (ad_meta.get("adset") or {}).get("targeting") or {}
            audience = _format_targeting_summary(targeting)

            spend = round(float(row.get("spend") or 0.0), 2)
            impressions = int(row.get("impressions") or 0)
            clicks = int(row.get("clicks") or 0)
            leads = extract_leads(row.get("actions"), lead_types)

            result.append({
                "ad_id": ad_id,
                "ad_name": row.get("ad_name") or ad_meta.get("name") or "",
                "campaign_id": str(row.get("campaign_id") or (ad_meta.get("campaign") or {}).get("id") or ""),
                "campaign_name": row.get("campaign_name") or (ad_meta.get("campaign") or {}).get("name") or "",
                "adset_id": str(row.get("adset_id") or (ad_meta.get("adset") or {}).get("id") or ""),
                "adset_name": row.get("adset_name") or (ad_meta.get("adset") or {}).get("name") or "",
                "creative_id": str(creative.get("id") or ""),
                "offer": offer,
                "audience": audience,
                "preview_url": preview_url,
                "copy_text": copy_text,
                "spend": spend,
                "impressions": impressions,
                "clicks": clicks,
                "leads": leads,
            })
        return result

    async def account_currency(self, account_id: str) -> str:
        info = await self._request(f"act_{account_id}", {"fields": "currency"})
        return str(info.get("currency") or "")

    async def level_insights(
        self, account_id: str, level: str, since: date, until: date, lead_types: list[str]
    ) -> list[dict[str, Any]]:
        """Итоги за период по кабинету, кампаниям, группам или объявлениям.

        Охват нельзя складывать между уровнями, поэтому каждый уровень запрашивается отдельно.
        """
        ids = {
            "account": "",
            "campaign": "campaign_id,campaign_name,",
            "adset": "campaign_id,adset_id,adset_name,",
            "ad": "campaign_id,adset_id,ad_id,ad_name,",
        }[level]
        rows = await self._paginate(
            f"act_{account_id}/insights",
            {
                "level": level,
                "fields": f"{ids}spend,impressions,reach,clicks,actions",
                "time_range": json.dumps({"since": since.isoformat(), "until": until.isoformat()}),
                "limit": 200,
            },
            max_pages=100,
            strict=True,
        )
        return [
            {
                "id": str(r.get(f"{level}_id") or ""),
                "name": r.get(f"{level}_name") or "",
                "campaign_id": str(r.get("campaign_id") or ""),
                "adset_id": str(r.get("adset_id") or ""),
                "spend": float(r.get("spend") or 0),
                "impressions": int(r.get("impressions") or 0),
                "reach": int(r.get("reach") or 0),
                "clicks": int(r.get("clicks") or 0),
                "leads": extract_leads(r.get("actions"), lead_types),
            }
            for r in rows
        ]

    async def level_objects(self, account_id: str, level: str, currency: str) -> list[dict[str, Any]]:
        """Статусы, бюджеты и вложенность кампаний, групп или объявлений (без архивных)."""
        fields = {
            "campaign": "id,name,status,effective_status,daily_budget,lifetime_budget",
            "adset": "id,name,status,effective_status,daily_budget,lifetime_budget,campaign_id",
            "ad": "id,name,status,effective_status,campaign_id,adset_id",
        }[level]
        rows = await self._paginate(f"act_{account_id}/{level}s", {"fields": fields, "limit": 200}, max_pages=100, strict=True)
        return [
            {
                "id": str(r.get("id") or ""),
                "name": r.get("name") or "",
                "status": r.get("effective_status"),
                "own_status": r.get("status"),
                "campaign_id": str(r.get("campaign_id") or ""),
                "adset_id": str(r.get("adset_id") or ""),
                "daily_budget": _money(r.get("daily_budget"), currency) or None,
                "lifetime_budget": _money(r.get("lifetime_budget"), currency) or None,
            }
            for r in rows
        ]

    async def region_breakdown(
        self, account_id: str, since: date, until: date, lead_types: list[str]
    ) -> list[dict[str, Any]]:
        """Выгружает разбивку показов, кликов, расхода и лидов по регионам (breakdowns=region)."""
        rows = await self._paginate(
            f"act_{account_id}/insights",
            {
                "fields": "spend,impressions,clicks,actions",
                "breakdowns": "region",
                "time_range": json.dumps({"since": since.isoformat(), "until": until.isoformat()}),
                "limit": 100,
            },
            max_pages=5,
        )
        out: list[dict[str, Any]] = []
        for r in rows:
            out.append({
                "region": str(r.get("region") or "Не указан"),
                "spend": round(float(r.get("spend") or 0.0), 2),
                "impressions": int(r.get("impressions") or 0),
                "clicks": int(r.get("clicks") or 0),
                "leads": extract_leads(r.get("actions"), lead_types),
            })
        return sorted(out, key=lambda x: (-x["leads"], -x["spend"]))


def _format_targeting_summary(targeting: dict[str, Any]) -> str:
    """Компактное текстовое описание аудитории из AdSet targeting."""
    if not targeting:
        return ""
    parts: list[str] = []
    age_min = targeting.get("age_min")
    age_max = targeting.get("age_max")
    if age_min or age_max:
        parts.append(f"{age_min or '?'}-{age_max or '?'}")
    genders = targeting.get("genders")
    if genders == [1]:
        parts.append("М")
    elif genders == [2]:
        parts.append("Ж")
    geo = targeting.get("geo_locations") or {}
    countries = geo.get("countries") or []
    cities = [c.get("name") for c in (geo.get("cities") or []) if isinstance(c, dict) and c.get("name")]
    if cities:
        parts.append(", ".join(cities[:3]))
    elif countries:
        parts.append(", ".join(countries[:3]))
    return " | ".join(parts)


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
