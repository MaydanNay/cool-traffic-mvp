"""Детерминированные фейковые данные для MOCK_MODE.

Одинаковые (project_id, дата) всегда дают одинаковые цифры — результат прогонов предсказуем.
Поведение задаётся полем mock_profile проекта:
  healthy  — всё в норме, алертов нет;
  high_cpl — CPL заметно выше порога;
  problems — отклонённые объявления, бюджет на исходе, расход без лидов.
"""
from __future__ import annotations

import hashlib
import random
from datetime import date, datetime, time, timedelta
from urllib.parse import quote
from zoneinfo import ZoneInfo

from app.collectors.crm import CrmDaily
from app.collectors.meta import HourBucket, MetaAccountStatus, MetaDaily
from app.config import Project, Settings

PROFILES = {
    "healthy": {"spend": (9000, 13000), "cpl": (450, 750)},
    "high_cpl": {"spend": (7000, 10000), "cpl": (1400, 2200)},
    "problems": {"spend": (5000, 8000), "cpl": (600, 900)},
}
SEED_DAYS = 14


def _rng(*parts) -> random.Random:
    digest = hashlib.sha256(":".join(str(p) for p in parts).encode()).hexdigest()
    return random.Random(int(digest[:16], 16))


def mock_meta_daily(project: Project, day: date, fraction: float = 1.0) -> MetaDaily:
    prof = PROFILES[project.mock_profile]
    rng = _rng(project.project_id, day, "meta")
    spend = rng.uniform(*prof["spend"]) * fraction
    impressions = int(rng.uniform(9000, 16000) * fraction)
    ctr = rng.uniform(0.8, 1.9) / 100
    clicks = int(impressions * ctr)
    leads = max(0, round(spend / rng.uniform(*prof["cpl"])))
    return MetaDaily(spend=round(spend, 2), impressions=impressions, clicks=clicks, leads=leads)


def mock_crm_daily(project: Project, day: date) -> CrmDaily:
    leads = mock_meta_daily(project, day).leads
    rng = _rng(project.project_id, day, "crm")
    records = round(leads * rng.uniform(0.35, 0.6))
    paid = round(records * rng.uniform(0.55, 0.85))
    revenue = round(paid * rng.uniform(3500, 6500), 2)
    return CrmDaily(records=records, paid=paid, revenue=revenue, source="mock")


class MockMetaClient:
    def __init__(self, project: Project, settings: Settings):
        self.project = project
        self.tz = settings.tz

    async def daily_insights(self, account_id: str, day: date, lead_types: list[str]) -> MetaDaily:
        now = datetime.now(self.tz)
        fraction = 1.0
        if day >= now.date():  # «сегодня» — неполный день, но не меньше четверти для стабильности
            fraction = max(0.25, (now.hour + now.minute / 60) / 24)
        return mock_meta_daily(self.project, day, fraction)

    async def daily_range(
        self, account_id: str, since: date, until: date, lead_types: list[str]
    ) -> dict[date, MetaDaily]:
        result, d = {}, since
        while d <= until:
            result[d] = await self.daily_insights(account_id, d, lead_types)
            d += timedelta(days=1)
        return result

    async def account_status(self, account_id: str) -> MetaAccountStatus:
        status = MetaAccountStatus(
            account_name=f"[MOCK] {self.project.name}",
            account_status=1,
            currency=self.project.currency,
            timezone_name=str(self.tz),
            amount_spent=150_000.0,
            spend_cap=None,
            active_campaigns=3,
        )
        if self.project.mock_profile == "problems":
            status.amount_spent = 296_500.0
            status.spend_cap = 300_000.0  # остаток 3 500 → «бюджет на исходе»
            status.disapproved_ads = [
                {"id": "120000000000001", "name": "Видео_оффер_скидка", "campaign": "Лиды | Широкая"},
                {"id": "120000000000002", "name": "Карусель_до_после", "campaign": "Лиды | LAL 3%"},
            ]
        return status

    async def hourly_activity(
        self, account_id: str, since: date, until: date, lead_types: list[str], tz: ZoneInfo
    ) -> list[HourBucket]:
        now = datetime.now(tz)
        buckets, day = [], since
        while day <= until:
            for hour in range(24):
                start = datetime.combine(day, time(hour), tzinfo=tz)
                if start > now:
                    break
                rng = _rng(self.project.project_id, day, hour, "hourly")
                spend = round(rng.uniform(150, 500), 2) if 7 <= hour <= 23 else 0.0
                leads = 0 if self.project.mock_profile == "problems" else int(spend > 0 and rng.random() < 0.5)
                buckets.append(HourBucket(start=start, spend=spend, leads=leads))
            day += timedelta(days=1)
        return buckets

    async def ad_insights_with_creatives(
        self, account_id: str, since: date, until: date, lead_types: list[str], max_pages: int = 20
    ) -> list[dict]:
        """Генерирует детерминированный набор объявлений и креативов для MOCK_MODE."""
        days = max(1, (until - since).days + 1)
        pid = self.project.project_id
        templates = [
            ("ad_top_1", "Кейс + скидка 20% на первый визит", "Скидка 20% на первичный приём",
             "25-45 | Ж | Локация 5 км", "Успейте записаться на диагностику со скидкой 20% до конца недели!", 1.45),
            ("ad_top_2", "Видео-отзыв клиента (Reels)", "Бесплатная консультация",
             "24-50 | Все | Город", "Смотрите реальный результат за 1 визит. Оставьте заявку в WhatsApp.", 1.15),
            ("ad_mid_3", "Сравнение до/после карусель", "Пакет «Старт» за 4 900",
             "28-55 | Ж | Интересы: красота/здоровье", "Подробный разбор программы и расчёт стоимости по кнопке.", 0.85),
            ("ad_low_4", "Общий баннер без оффера", "Узнать подробнее",
             "18-65 | Широкая", "Мы открылись рядом с вами. Заходите в профиль.", 0.35),
        ]
        rows = []
        for idx, (suffix, ad_name, offer, audience, copy_text, perf) in enumerate(templates, 1):
            rng = _rng(pid, since, idx, "playbook")
            spend = round(rng.uniform(1200, 3500) * (days / 7), 2)
            impressions = int(spend * rng.uniform(6, 12))
            clicks = max(1, int(impressions * rng.uniform(0.009, 0.025) * perf))
            leads = max(0, int((clicks * rng.uniform(0.08, 0.22)) * perf))
            if self.project.mock_profile == "problems" and idx == 4:
                leads = 0
            rows.append({
                "ad_id": f"{pid}_{suffix}",
                "ad_name": ad_name,
                "campaign_id": f"{pid}_camp_{idx}",
                "campaign_name": f"{self.project.name} — Основная",
                "adset_id": f"{pid}_adset_{idx}",
                "adset_name": audience,
                "creative_id": f"cr_{pid}_{idx}",
                "offer": offer,
                "audience": audience,
                "preview_url": _mock_creative_svg(ad_name, offer, idx),
                "copy_text": copy_text,
                "spend": spend,
                "impressions": impressions,
                "clicks": clicks,
                "leads": leads,
            })
        return rows

    async def account_currency(self, account_id: str) -> str:
        return "KZT"  # демо-суммы витрины сразу считаются тенге

    async def level_insights(
        self, account_id: str, level: str, since: date, until: date, lead_types: list[str]
    ) -> list[dict]:
        ads = await self.ad_insights_with_creatives(account_id, since, until, lead_types)
        numbers = ("spend", "impressions", "clicks", "leads")
        rows: dict[str, dict] = {}
        for ad in ads:
            key = str(ad.get(f"{level}_id") or "")
            row = rows.setdefault(key, {
                "id": key,
                "name": f"Лиды | {ad['ad_name']}" if level == "campaign" else ad.get(f"{level}_name") or "",
                "campaign_id": ad["campaign_id"],
                "adset_id": ad["adset_id"],
                **dict.fromkeys(numbers, 0),
            })
            for n in numbers:
                row[n] = round(row[n] + ad[n], 2)
            row["reach"] = int(row["impressions"] * 0.82)
        return list(rows.values())

    async def level_objects(self, account_id: str, level: str, currency: str) -> list[dict]:
        day = datetime.now(self.tz).date()
        rows = await self.level_insights(account_id, level, day, day, [])
        for idx, row in enumerate(rows, 1):
            row["status"] = row["own_status"] = "ACTIVE" if idx < 4 else "PAUSED"
            row["daily_budget"] = 5000.0 if level == "campaign" else None
            row["lifetime_budget"] = None
        return rows

    async def region_breakdown(
        self, account_id: str, since: date, until: date, lead_types: list[str]
    ) -> list[dict]:
        """Детерминированная разбивка по регионам Казахстана для MOCK_MODE."""
        days = max(1, (until - since).days + 1)
        regions = [
            ("Алматы", 0.36),
            ("Астана", 0.27),
            ("Шымкент", 0.16),
            ("Караганда", 0.12),
            ("Атырау", 0.09),
        ]
        rng = _rng(self.project.project_id, since, until, "regions")
        base_spend = rng.uniform(55000, 95000) * (days / 7)
        base_imp = int(base_spend * rng.uniform(1.8, 3.2))
        base_leads = max(8, int(base_spend / rng.uniform(1200, 2200)))
        out = []
        for region, weight in regions:
            sp = round(base_spend * weight, 2)
            imp = int(base_imp * weight)
            clk = max(1, int(imp * rng.uniform(0.012, 0.024)))
            ld = max(0, round(base_leads * weight))
            out.append({
                "region": region,
                "spend": sp,
                "impressions": imp,
                "clicks": clk,
                "leads": ld,
            })
        return out


def _mock_creative_svg(title: str, offer: str, idx: int) -> str:
    palettes = [
        ("#0f766e", "#134e4a", "#ccfbf1"),
        ("#1d4ed8", "#1e3a8a", "#dbeafe"),
        ("#6d28d9", "#4c1d95", "#ede9fe"),
        ("#334155", "#0f172a", "#e2e8f0"),
    ]
    c1, c2, text_sub = palettes[(idx - 1) % len(palettes)]
    safe_t = (title or "Креатив")[:26].replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    safe_o = (offer or "")[:32].replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">'
        f'<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
        f'<stop offset="0%" stop-color="{c1}"/><stop offset="100%" stop-color="{c2}"/>'
        f'</linearGradient></defs>'
        f'<rect width="320" height="200" rx="16" fill="url(#g)"/>'
        f'<circle cx="280" cy="36" r="52" fill="rgba(255,255,255,0.08)"/>'
        f'<rect x="20" y="20" width="84" height="22" rx="11" fill="rgba(255,255,255,0.18)"/>'
        f'<text x="62" y="35" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" font-weight="700" fill="#fff">META ADS</text>'
        f'<text x="20" y="108" font-family="Arial,sans-serif" font-size="17" font-weight="700" fill="#fff">{safe_t}</text>'
        f'<text x="20" y="134" font-family="Arial,sans-serif" font-size="12" fill="{text_sub}">{safe_o}</text>'
        f'<rect x="20" y="152" width="128" height="28" rx="8" fill="#ffffff"/>'
        f'<text x="84" y="170" text-anchor="middle" font-family="Arial,sans-serif" font-size="11" font-weight="700" fill="{c2}">Написать в WhatsApp</text>'
        f'</svg>'
    )
    return "data:image/svg+xml;utf8," + quote(svg)


def seed_mock_sheet(backend, project: Project, settings: Settings) -> None:
    """Заполняет новый mock-лист историей за 14 дней (до позавчера включительно),
    чтобы /run/report работал сразу, а /run/rnp за вчера вставлял новую строку."""
    from app.sheets import build_rnp_row, upsert_rnp_rows

    today = datetime.now(settings.tz).date()
    seed_time = datetime.combine(today, time(8), tzinfo=settings.tz)
    rows = []
    for offset in range(SEED_DAYS + 1, 1, -1):
        day = today - timedelta(days=offset)
        status = MetaAccountStatus(active_campaigns=3)
        rows.append(build_rnp_row(day, mock_meta_daily(project, day), mock_crm_daily(project, day), status, seed_time))
    upsert_rnp_rows(backend, rows)
