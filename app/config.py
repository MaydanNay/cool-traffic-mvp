"""Загрузка настроек из .env и списка проектов из projects.yaml / projects.json."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo

import yaml
from dotenv import load_dotenv
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

load_dotenv()

_ENV_PATTERN = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}")


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on", "y"}


def _env_str(name: str, default: str | None = None) -> str | None:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip()


def _env_float(name: str, default: float) -> float:
    raw = _env_str(name)
    return float(raw) if raw is not None else default


class Settings(BaseModel):
    mock_mode: bool = False
    dry_run: bool = False
    timezone: str = "Europe/Moscow"
    log_level: str = "INFO"

    projects_file: str = "projects.yaml"
    state_db_path: str = "data/state.db"
    mock_data_dir: str = "data/mock"

    api_token: str | None = None  # если задан — /run/* требуют заголовок X-API-Key

    meta_access_token: str | None = None
    meta_api_version: str = "v23.0"
    fx_rates_kzt: str | None = None  # свои курсы к тенге: «USD=520.5,RUB=5.8», иначе курс Нацбанка РК
    meta_app_secret: str | None = None  # проверка подписи X-Hub-Signature-256 вебхуков Meta
    meta_verify_token: str | None = None  # для общего вебхука /webhooks/meta (один на приложение)

    telegram_bot_token: str | None = None
    telegram_default_chat_id: str | None = None

    google_service_account_file: str | None = None
    google_service_account_json: str | None = None

    llm_base_url: str | None = None
    llm_api_key: str | None = None
    llm_model: str = "gpt-4o-mini"
    llm_temperature: float | None = 0.2

    scheduler_enabled: bool = True
    rnp_cron: str = "0 8 * * *"
    rnp_lookback_days: int = Field(default=3, ge=1, le=31)
    alerts_interval_minutes: int = 120
    report_cron: str = "0 9 * * mon"
    playbooks_cron: str = "0 10 * * mon"
    playbooks_lookback_days: int = Field(default=7, ge=1, le=90)
    playbooks_top_n: int = Field(default=10, ge=1, le=100)

    notion_api_token: str | None = None
    notion_playbooks_database_id: str | None = None

    alert_cooldown_hours: float = 6
    alert_critical_cooldown_hours: float = 2

    # ---- онбординг
    onboarding_webhook_secret: str | None = None
    drive_root_folder_id: str | None = None
    rnp_template_sheet_id: str | None = None
    google_share_emails: str | None = None
    telegram_forum_group_id: str | None = None
    telegram_admin_chat_id: str | None = None

    # ---- Meta CAPI
    capi_whatsapp_qualified_event: Literal["LeadSubmitted", "QualifiedLead"] = "LeadSubmitted"

    @property
    def tz(self) -> ZoneInfo:
        return ZoneInfo(self.timezone)


def _messaging_event(raw: str) -> Literal["LeadSubmitted", "QualifiedLead"]:
    """Название квал. лида для событий переписки. «Lead» Meta здесь не принимает,
    поэтому старое значение из настроек превращается в LeadSubmitted."""
    return "QualifiedLead" if str(raw).strip() == "QualifiedLead" else "LeadSubmitted"


def load_settings() -> Settings:
    temperature_raw = _env_str("LLM_TEMPERATURE", "0.2")
    wa_qual = _messaging_event(_env_str("CAPI_WHATSAPP_QUALIFIED_EVENT", "LeadSubmitted"))
    return Settings(
        mock_mode=_env_bool("MOCK_MODE", False),
        dry_run=_env_bool("DRY_RUN", False),
        timezone=_env_str("TZ", "Europe/Moscow"),
        log_level=_env_str("LOG_LEVEL", "INFO"),
        projects_file=_env_str("PROJECTS_FILE", "projects.yaml"),
        state_db_path=_env_str("STATE_DB_PATH", "data/state.db"),
        fx_rates_kzt=_env_str("FX_RATES_KZT"),
        mock_data_dir=_env_str("MOCK_DATA_DIR", "data/mock"),
        api_token=_env_str("API_TOKEN"),
        meta_access_token=_env_str("META_ACCESS_TOKEN"),
        meta_api_version=_env_str("META_API_VERSION", "v23.0"),
        meta_app_secret=_env_str("META_APP_SECRET"),
        meta_verify_token=_env_str("META_VERIFY_TOKEN"),
        telegram_bot_token=_env_str("TELEGRAM_BOT_TOKEN"),
        telegram_default_chat_id=_env_str("TELEGRAM_DEFAULT_CHAT_ID"),
        google_service_account_file=_env_str("GOOGLE_SERVICE_ACCOUNT_FILE"),
        google_service_account_json=_env_str("GOOGLE_SERVICE_ACCOUNT_JSON"),
        llm_base_url=_env_str("LLM_BASE_URL"),
        llm_api_key=_env_str("LLM_API_KEY"),
        llm_model=_env_str("LLM_MODEL", "gpt-4o-mini"),
        llm_temperature=None if temperature_raw.lower() == "none" else float(temperature_raw),
        scheduler_enabled=_env_bool("SCHEDULER_ENABLED", True),
        rnp_cron=_env_str("RNP_CRON", "0 8 * * *"),
        rnp_lookback_days=int(_env_float("RNP_LOOKBACK_DAYS", 3)),
        alerts_interval_minutes=int(_env_float("ALERTS_INTERVAL_MINUTES", 120)),
        report_cron=_env_str("REPORT_CRON", "0 9 * * mon"),
        playbooks_cron=_env_str("PLAYBOOKS_CRON", "0 10 * * mon"),
        playbooks_lookback_days=int(_env_float("PLAYBOOKS_LOOKBACK_DAYS", 7)),
        playbooks_top_n=int(_env_float("PLAYBOOKS_TOP_N", 10)),
        notion_api_token=_env_str("NOTION_API_TOKEN"),
        notion_playbooks_database_id=_env_str("NOTION_PLAYBOOKS_DATABASE_ID"),
        alert_cooldown_hours=_env_float("ALERT_COOLDOWN_HOURS", 6),
        alert_critical_cooldown_hours=_env_float("ALERT_CRITICAL_COOLDOWN_HOURS", 2),
        onboarding_webhook_secret=_env_str("ONBOARDING_WEBHOOK_SECRET"),
        drive_root_folder_id=_env_str("DRIVE_ROOT_FOLDER_ID"),
        rnp_template_sheet_id=_env_str("RNP_TEMPLATE_SHEET_ID"),
        google_share_emails=_env_str("GOOGLE_SHARE_EMAILS"),
        telegram_forum_group_id=_env_str("TELEGRAM_FORUM_GROUP_ID"),
        telegram_admin_chat_id=_env_str("TELEGRAM_ADMIN_CHAT_ID"),
        capi_whatsapp_qualified_event=wa_qual,
    )


# ---------------------------------------------------------------- проекты

DEFAULT_LEAD_ACTION_TYPES = [
    "lead",
    "onsite_conversion.lead_grouped",
    "offsite_conversion.fb_pixel_lead",
]


class AlertRules(BaseModel):
    max_cpl: float | None = None
    # минимальный расход (в валюте кабинета), начиная с которого проверяем CPL и «нет лидов»
    min_spend: float = 0
    low_budget_amount: float | None = None
    min_balance_ratio: float | None = Field(default=None, ge=0, le=1)
    no_leads_hours: int | None = 24
    cooldown_hours: float | None = None  # переопределяет ALERT_COOLDOWN_HOURS для проекта


FEATURE_NAMES = ("rnp", "alerts", "weekly_report", "leads_webhook")


class Features(BaseModel):
    """Какие модули работают для проекта. Нет блока features → всё включено (как раньше).

    extra="forbid": опечатка (например, weekly_reports) — ошибка при старте, а не молча включённый модуль.
    """

    model_config = ConfigDict(extra="forbid")

    rnp: bool = True
    alerts: bool = True
    weekly_report: bool = True
    leads_webhook: bool = True
    attribution: bool = Field(default=False, exclude=True)
    capi: bool = Field(default=False, exclude=True)
    playbooks: bool = Field(default=True, exclude=True)

    def enabled_list(self) -> list[str]:
        return [name for name in FEATURE_NAMES if getattr(self, name)]


class Project(BaseModel):
    project_id: str
    workspace_id: str | None = None
    name: str
    niche: str | None = None
    enabled: bool = True
    currency: str = "RUB"
    notion_database_id: str | None = None

    meta_ad_account_id: str | None = None
    meta_access_token: str | None = None
    # Порядок важен: берётся ПЕРВЫЙ найденный тип (типы Meta пересекаются, суммировать нельзя)
    lead_action_types: list[str] = Field(default_factory=lambda: list(DEFAULT_LEAD_ACTION_TYPES))

    # По умолчанию none: проект без crm_type не должен получать фейковые цифры в боевом режиме
    crm_type: Literal["altegio", "amocrm", "mock", "none"] = "none"
    crm_api_key: str | None = None  # Altegio: partner token; amoCRM: long-lived token
    crm_user_token: str | None = None  # Altegio: user token
    crm_company_id: str | None = None  # Altegio: ID филиала
    crm_domain: str | None = None  # amoCRM: example.amocrm.ru
    crm_pipeline_id: int | None = None  # amoCRM: фильтр по воронке (опц.)

    google_sheet_id: str | None = None
    sheet_tab_name: str = "РНП"

    telegram_chat_id: str | None = None

    # ---- приём лидов (app/webhooks.py)
    leads_sheet_tab_name: str = "Лиды"
    webhook_secret: str | None = None  # секрет для POST /webhooks/lead/{project_id}
    meta_verify_token: str | None = None  # verify token вебхука Meta Lead Ads для проекта
    meta_page_id: str | None = None  # ID страницы — для общего вебхука /webhooks/meta
    meta_page_access_token: str | None = None  # токен для чтения лидов (иначе META_ACCESS_TOKEN)

    # ---- сквозная аналитика и Meta CAPI
    meta_pixel_id: str | None = None
    meta_dataset_id: str | None = None
    capi_access_token: str | None = None
    capi_test_event_code: str | None = None
    capi_whatsapp_qualified_event: Literal["LeadSubmitted", "QualifiedLead"] | None = None
    meta_waba_id: str | None = None  # ID аккаунта WhatsApp Business: обязателен для событий WhatsApp
    meta_ig_account_id: str | None = None  # ID бизнес-аккаунта Instagram: обязателен для событий из директа
    meta_ig_dataset_id: str | None = None  # датасет Instagram, если он отличается от общего
    gross_margin_pct: float | None = Field(default=None, gt=0, le=100)
    attribution_enabled: bool = False
    capi_enabled: bool = False

    alert_rules: AlertRules = Field(default_factory=AlertRules)
    features: Features = Field(default_factory=Features)

    # только для MOCK_MODE: healthy | high_cpl | problems
    mock_profile: Literal["healthy", "high_cpl", "problems"] = "healthy"

    @field_validator("meta_ad_account_id", mode="before")
    @classmethod
    def _strip_act_prefix(cls, v: Any) -> Any:
        if v is None:
            return v
        v = str(v).strip()
        return v[4:] if v.startswith("act_") else v

    @field_validator("telegram_chat_id", "crm_company_id", "meta_page_id", "meta_pixel_id", "meta_dataset_id", "meta_waba_id",
                     "meta_ig_account_id", "meta_ig_dataset_id", mode="before")
    @classmethod
    def _to_str(cls, v: Any) -> Any:
        return None if v is None else str(v)

    @field_validator("capi_whatsapp_qualified_event", mode="before")
    @classmethod
    def _qualified_event(cls, v: Any) -> Any:
        return _messaging_event(v) if v else None

    @field_validator("features", "alert_rules", mode="before")
    @classmethod
    def _empty_block(cls, v: Any) -> Any:
        return {} if v is None else v  # «features:» без значений в YAML = блок по умолчанию

    @model_validator(mode="after")
    def _leads_tab_differs(self) -> "Project":
        if self.leads_sheet_tab_name.strip().lower() == self.sheet_tab_name.strip().lower():
            raise ValueError("leads_sheet_tab_name должен отличаться от sheet_tab_name (лист РНП)")
        return self

    def meta_token(self, settings: Settings) -> str | None:
        return self.meta_access_token or settings.meta_access_token

    def chat_id(self, settings: Settings) -> str | None:
        return self.telegram_chat_id or settings.telegram_default_chat_id

    def capi_token(self, settings: Settings) -> str | None:
        return self.capi_access_token or self.meta_access_token or settings.meta_access_token

    @property
    def capi_target_id(self) -> str | None:
        return self.meta_dataset_id or self.meta_pixel_id

    def whatsapp_qualified_event(self, settings: Settings) -> Literal["LeadSubmitted", "QualifiedLead"]:
        return self.capi_whatsapp_qualified_event or settings.capi_whatsapp_qualified_event

    @property
    def attribution_on(self) -> bool:
        return self.attribution_enabled or self.features.attribution

    @property
    def capi_on(self) -> bool:
        return self.capi_enabled or self.features.capi


def _expand_env(value: Any) -> Any:
    """Подставляет ${VAR} и ${VAR:-default} из окружения во все строки конфига."""
    if isinstance(value, dict):
        return {k: _expand_env(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_expand_env(v) for v in value]
    if isinstance(value, str):
        def repl(m: re.Match) -> str:
            return os.getenv(m.group(1)) or (m.group(2) or "")

        expanded = _ENV_PATTERN.sub(repl, value)
        if _ENV_PATTERN.fullmatch(value) and expanded == "":
            return None  # пустая переменная → поле не задано
        return expanded
    return value


def load_projects(settings: Settings, only_enabled: bool = True) -> list[Project]:
    path = Path(settings.projects_file)
    if not path.exists():
        raise FileNotFoundError(f"Файл проектов не найден: {path.resolve()}")
    text = path.read_text(encoding="utf-8")
    raw = json.loads(text) if path.suffix == ".json" else yaml.safe_load(text)
    if isinstance(raw, dict):
        raw = raw.get("projects", [])
    raw = raw or []
    projects = [Project(**_expand_env(item)) for item in raw]
    ids = [p.project_id for p in projects]
    dupes = {i for i in ids if ids.count(i) > 1}
    if dupes:
        raise ValueError(f"Повторяющиеся project_id в {path}: {sorted(dupes)}")
    return [p for p in projects if p.enabled or not only_enabled]


def select_projects(settings: Settings, project_id: str | None = None) -> list[Project]:
    projects = load_projects(settings)
    if project_id:
        projects = [p for p in projects if p.project_id == project_id]
        if not projects:
            raise KeyError(f"Проект '{project_id}' не найден или выключен")
    return projects


def select_projects_for_workspace(
    settings: Settings,
    project_id: str | None = None,
    workspace_id: str | None = None,
) -> list[Project]:
    """Фильтрует активные проекты с учётом мульти-тенантной изоляции по workspace_id."""
    projects = load_projects(settings)
    ws = (workspace_id or "").strip()
    if ws:
        if ws == "default":
            projects = [p for p in projects if p.workspace_id is None or p.workspace_id == "default"]
        else:
            projects = [p for p in projects if p.workspace_id == ws]
    if project_id:
        projects = [p for p in projects if p.project_id == project_id]
        if not projects:
            raise KeyError(f"Проект '{project_id}' не найден или недоступен для workspace")
    return projects
