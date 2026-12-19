# Cool Traffic MVP — РНП + Алерты + Автоотчёты

Один лёгкий сервис (1 Docker-контейнер, 1 процесс), который:

1. **Каждый день в 08:00** заполняет лист `РНП` в Google Sheets данными за вчера: Meta Ads + CRM (Altegio / amoCRM).
2. **Каждые 2 часа** проверяет алерты (CPL, бюджет, баны, «нет лидов») и пишет в Telegram, без спама.
3. **По понедельникам в 09:00** собирает черновик недельного отчёта с выводами LLM и отправляет его таргетологу в Telegram.

Стек: Python 3.12, FastAPI, APScheduler, httpx, gspread, OpenAI SDK (любой совместимый API), SQLite.

---

## Быстрый старт (mock-режим, без ключей)

```bash
cp .env.example .env          # там уже MOCK_MODE=true
docker compose up --build -d
```

```bash
curl -X POST localhost:8000/run/rnp      # синк РНП (повторный вызов обновит ту же строку)
curl -X POST localhost:8000/run/alerts   # алерты (повторный вызов ничего не отправит)
curl -X POST localhost:8000/run/report   # черновик недельного отчёта
curl localhost:8000/health               # статус + время последних прогонов
curl localhost:8000/outbox               # что ушло бы в Telegram
```

Документация API (Swagger): http://localhost:8000/docs

Что происходит в `MOCK_MODE=true`:

| Внешний сервис | Замена |
|---|---|
| Meta Marketing API, CRM | детерминированные фейковые данные (`app/mock_data.py`) — одинаковые при каждом прогоне |
| Google Sheets | JSON-файл `/app/data/mock/sheets/<project_id>__РНП.json`; при первом обращении заполняется историей за 14 дней |
| Telegram | сообщения пишутся в лог контейнера и таблицу `outbox` (см. `GET /outbox`) |
| LLM | шаблонный отчёт по тем же фактам |

Сценарий каждого проекта задаётся полем `mock_profile` в `projects.yaml`:
`healthy` (алертов нет), `high_cpl` (CPL выше порога), `problems` (отклонённые объявления, бюджет на исходе, нет лидов).

Посмотреть mock-таблицу:

```bash
docker compose exec cool-traffic cat "/app/data/mock/sheets/dental_msk__РНП.json"
```

## Режимы

| Переменная | Что делает |
|---|---|
| `MOCK_MODE=true` | ничего не ходит наружу, весь пайплайн на фейковых данных |
| `DRY_RUN=true` | реальные API **читаются**, но в Sheets ничего не пишется и в Telegram ничего не шлётся (всё уходит в лог и `outbox`). Удобно для первой проверки боевых токенов |
| оба `false` | боевой режим |

---

## Подключение боевых интеграций

### 1. Google Service Account (Sheets)

1. [Google Cloud Console](https://console.cloud.google.com/) → создайте проект (или возьмите существующий).
2. **APIs & Services → Library** → включите **Google Sheets API** и **Google Drive API**.
3. **IAM & Admin → Service Accounts → Create service account** (роли не нужны).
4. Откройте аккаунт → **Keys → Add key → Create new key → JSON**. Скачается файл.
5. Положите его в `./secrets/service_account.json` и дайте контейнеру право чтения:
   ```bash
   chmod 644 secrets/service_account.json
   ```
   (Контейнер работает от непривилегированного пользователя. Альтернатива — вставить весь JSON одной строкой в `GOOGLE_SERVICE_ACCOUNT_JSON`.)
6. Скопируйте email сервис-аккаунта (`...@...iam.gserviceaccount.com`) и **дайте ему доступ «Редактор»** к таблице каждого клиента (кнопка «Настройки доступа»).
7. В `projects.yaml` укажите `google_sheet_id` — это часть URL таблицы между `/d/` и `/edit`.

Как сервис работает с таблицей:

* пишет **только** в лист `sheet_tab_name` (по умолчанию `РНП`); если листа нет — создаёт его. Другие листы, дашборды и Apps Script не трогаются;
* колонки ищутся **по заголовкам в первой строке**. Недостающие заголовки дописываются справа. Свои колонки с формулами можно держать рядом — сервис их не перезаписывает;
* ключ строки — колонка `Дата`. Если дата уже есть, строка обновляется, иначе добавляется после последней заполненной даты (повторный синк не создаёт дублей);
* распознаются даты в форматах Google Sheets (дата-ячейка), `2025-12-31`, `31.12.2025`.

Колонки листа РНП: `Дата, Расход, Показы, Клики, CTR %, Лиды, CPL, Записи/сделки (CRM), Продажи/оплаты (CRM), Выручка, Конверсия лид→продажа %, ROAS, Активные кампании, Отклонённые объявления, Обновлено`.

### 2. Meta Marketing API token

Лучше использовать бессрочный токен **системного пользователя**, а не личный токен (личный протухает за ~60 дней):

1. [Meta Business Suite](https://business.facebook.com/settings) → **Пользователи → Системные пользователи → Добавить** (роль «Сотрудник» или «Администратор»).
2. **Назначить ресурсы** → выберите рекламные аккаунты клиентов → права «Управление кампаниями» (минимум — просмотр результатов).
3. Нужно приложение Meta с продуктом **Marketing API** ([developers.facebook.com](https://developers.facebook.com/apps)), привязанное к бизнес-менеджеру.
4. У системного пользователя: **Сгенерировать новый маркер** → выберите приложение → разрешения `ads_read` (и `ads_management`, если нужно) → срок действия «Никогда».
5. Токен → `META_ACCESS_TOKEN` в `.env`. Если для какого-то клиента нужен отдельный токен — `meta_access_token: ${META_TOKEN_CLIENT}` в `projects.yaml`.
6. `meta_ad_account_id` — ID рекламного кабинета (с префиксом `act_` или без).

Лиды считаются по полю `actions`. По умолчанию берётся **первый найденный** тип из списка `lead`, `onsite_conversion.lead_grouped`, `offsite_conversion.fb_pixel_lead` (типы Meta пересекаются, поэтому их нельзя суммировать). Если лид у клиента — это, например, переписка или кастомная конверсия, переопределите в проекте:

```yaml
lead_action_types: ["onsite_conversion.messaging_conversation_started_7d"]
```

Если токен протух или потерян доступ к кабинету, приходит алерт `Ошибка Meta API`.

### 3. Telegram Bot Token

1. Напишите [@BotFather](https://t.me/BotFather) → `/newbot` → получите токен → `TELEGRAM_BOT_TOKEN` в `.env`.
2. Добавьте бота в рабочий чат проекта (для групп — дайте право писать сообщения).
3. Узнайте `chat_id`: напишите в чат любое сообщение и откройте
   `https://api.telegram.org/bot<TOKEN>/getUpdates` — значение `chat.id` (у групп начинается с `-100`).
4. Укажите `telegram_chat_id` в проекте или общий `TELEGRAM_DEFAULT_CHAT_ID`.

### 4. LLM (недельные отчёты)

Подходит любой OpenAI-совместимый API:

```env
# OpenRouter
LLM_BASE_URL=https://openrouter.ai/api/v1
LLM_API_KEY=sk-or-...
LLM_MODEL=openai/gpt-4o-mini
# или OpenAI: LLM_BASE_URL пустой, LLM_MODEL=gpt-4o-mini
```

В LLM уходит только JSON с агрегатами (расход, лиды, CPL, продажи, выручка, ROAS, CTR, динамика в %, замечания о качестве данных). Системный промпт (`app/reporter.py`) запрещает выдумывать факты про креативы и аудитории и задаёт структуру ответа: *сводка цифр → что выросло или просело → 2–3 гипотезы и вопроса для таргетолога*. Если LLM не настроена или недоступна, отчёт всё равно приходит: в шаблонном виде, с пометкой.

### 5. CRM

**Altegio** (`crm_type: altegio`): `crm_api_key` — partner token, `crm_user_token` — user token, `crm_company_id` — ID филиала.
* `Записи/сделки` — записи, **созданные** за день;
* `Продажи/оплаты` — визиты за день со статусом «клиент пришёл» (`attendance = 1`);
* `Выручка` — сумма `cost` услуг в этих визитах.

**amoCRM** (`crm_type: amocrm`): `crm_api_key` — долгосрочный токен интеграции, `crm_domain` — `company.amocrm.ru`, опционально `crm_pipeline_id`.
* `Записи/сделки` — сделки, созданные за день;
* `Продажи` — сделки, закрытые за день в статусе «Успешно реализовано» (142);
* `Выручка` — сумма их бюджета.

`crm_type: none` — CRM-колонки остаются пустыми, `mock` — фейковые данные.
Если CRM упала, строка РНП всё равно пишется (по данным Meta), а в ответе будет предупреждение.

---

## projects.yaml

```yaml
projects:
  - project_id: dental_msk          # уникальный ключ
    name: "Стоматология «Улыбка»"
    currency: RUB
    meta_ad_account_id: "act_123"
    crm_type: altegio               # altegio | amocrm | mock | none
    crm_api_key: ${ALTEGIO_PARTNER_TOKEN}   # секреты — из .env
    crm_user_token: ${ALTEGIO_USER_TOKEN_DENTAL}
    crm_company_id: "123456"
    google_sheet_id: "1AbC..."
    sheet_tab_name: "РНП"           # по умолчанию РНП
    telegram_chat_id: "-100123..."
    enabled: true                   # false — проект пропускается
    alert_rules:
      max_cpl: 1000                 # порог CPL
      min_spend: 500                # CPL и «нет лидов» проверяем только при расходе выше
      low_budget_amount: 5000       # остаток лимита кабинета меньше суммы…
      min_balance_ratio: 0.1        # …или меньше 10% лимита
      no_leads_hours: 24
      cooldown_hours: 6             # опционально: антиспам для проекта
```

`${VAR}` и `${VAR:-default}` подставляются из окружения. Файл перечитывается при каждом запуске задачи: правки порогов применяются без рестарта (в Docker он смонтирован read-only из корня репозитория). Можно использовать `projects.json` с той же структурой, указав `PROJECTS_FILE`.

## Алерты

| Тип | Условие | Важность |
|---|---|---|
| `account_disabled` | кабинет заблокирован или закрыт (status 2/101) | критичный |
| `account_unsettled` | проблема с оплатой (status 3) | критичный |
| `budget_exhausted` | лимит расходов кабинета исчерпан | критичный |
| `account_status` | risk review / grace period / pending closure | обычный |
| `low_budget` | остаток лимита ≤ `low_budget_amount` или ≤ `min_balance_ratio` | обычный |
| `ads_disapproved` | есть отклонённые объявления | обычный |
| `high_cpl` | CPL за сегодня > `max_cpl` при расходе ≥ `min_spend` | обычный |
| `no_leads` | 0 лидов за `no_leads_hours` часов при расходе > `min_spend` (почасовая статистика Meta) | обычный |
| `meta_api_error` | ошибка доступа к Meta API (например, протух токен) | обычный |

**Антиспам** (`state.db`, таблица `alert_log`): ключ — `project_id + alert_type + fingerprint`. Однотипный алерт отправляется не чаще раза в `ALERT_COOLDOWN_HOURS` (6 ч), критичный — раз в `ALERT_CRITICAL_COOLDOWN_HOURS` (2 ч), пока проблема не устранена. `fingerprint` меняется при изменении сути: например, если отклонили **новые** объявления, алерт придёт сразу, не дожидаясь окончания cooldown. Все новые алерты по проекту приходят одним сообщением. Если отправка в Telegram не удалась, алерт не помечается отправленным, и сервис повторит его при следующей проверке.

> **Бюджет** считается по «Лимиту расходов аккаунта» (`spend_cap − amount_spent`). Чтобы алерт о бюджете работал, задайте лимит в Ads Manager → Настройки оплаты. Остаток предоплаченного баланса Meta API надёжно не отдаёт, поэтому в MVP он не используется.

## API

| Метод | Описание |
|---|---|
| `GET /health` | статус, режимы, ближайшие запуски по расписанию, результаты последних прогонов |
| `POST /run/rnp?date=YYYY-MM-DD&project_id=...` | синк РНП (по умолчанию за вчера; параметр `date` — для дозаливки) |
| `POST /run/alerts?project_id=...` | проверка алертов |
| `POST /run/report?end_date=YYYY-MM-DD&project_id=...` | черновик отчёта (неделя, заканчивающаяся `end_date`, по умолчанию вчера) |
| `GET /outbox?limit=20` | последние исходящие сообщения |

Ответ: `{"job", "run_id", "status": "ok|partial|error", "result": {...по проектам..., "errors": {...}}}`. Ошибка одного проекта не останавливает остальные (статус `partial`). HTTP 500 возвращается, только если упало всё; HTTP 409 — если задача уже выполняется.

Если задан `API_TOKEN`, эндпоинты `/run/*` и `/outbox` требуют заголовок `X-API-Key`. **Не выставляйте порт 8000 в интернет без `API_TOKEN`** (или закройте его файрволом и оставьте доступ только через localhost/VPN).

## Расписание

Часовой пояс задаётся в `TZ`:

```env
RNP_CRON=0 8 * * *
ALERTS_INTERVAL_MINUTES=120
REPORT_CRON=0 9 * * mon      # дни недели — именами! В APScheduler 0 = понедельник
SCHEDULER_ENABLED=true
```

Планировщик работает внутри процесса, поэтому запускайте **ровно один** экземпляр с одним воркером uvicorn (так настроено в Dockerfile).

## Локальная разработка и тесты

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest -q
MOCK_MODE=true SCHEDULER_ENABLED=false uvicorn app.main:app --reload
```

Тесты проверяют в mock-режиме все три эндпоинта, идемпотентность РНП, антиспам алертов, сохранность чужих колонок в листе и подсчёт лидов без задвоения.

## Структура

```
app/
  main.py          FastAPI + APScheduler, лог запусков, блокировки от параллельных прогонов
  config.py        .env + projects.yaml (валидация pydantic, подстановка ${VAR})
  storage.py       SQLite: runs, alert_log (антиспам), outbox
  collectors/meta.py   Insights, статусы кабинета/кампаний/объявлений, почасовая статистика
  collectors/crm.py    Altegio / amoCRM
  sheets.py        upsert строки РНП по дате, чтение агрегатов
  rnp.py           задача sync_rnp
  alerts.py        правила алертов + антиспам + отправка
  reporter.py      недельные факты → LLM → Telegram
  notifier.py      Telegram Bot API (разбивка длинных сообщений, ретраи на 429)
  mock_data.py     фейковые данные для MOCK_MODE
```

## Что сознательно не входит в MVP

Сквозная аналитика до креатива, Meta Conversions API, очереди задач, RBAC и мультиинстанс.

## Что проверить при первом боевом запуске

В `DRY_RUN=true` прогоните `/run/rnp` и `/run/alerts` по одному проекту (`?project_id=...`) и сверьте цифры с Ads Manager и CRM. Особенно:

* какие `lead_action_types` считаются лидом у конкретного клиента;
* в Altegio: какие записи считать «оплатой» (сейчас это `attendance = 1`) и подходит ли поле `cost` для выручки;
* в amoCRM: нужен ли фильтр по воронке (`crm_pipeline_id`).
