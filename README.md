# Cool Traffic MVP — РНП + Алерты + Автоотчёты

Один лёгкий сервис (1 Docker-контейнер, 1 процесс), который:

1. **Каждый день в 08:00** заполняет лист `РНП` в Google Sheets: Meta Ads + CRM (Altegio / amoCRM), вчерашний день плюс пересинк двух предыдущих.
2. **Каждые 2 часа** проверяет алерты (CPL, бюджет, баны, «нет лидов») и пишет в Telegram, без спама.
3. **По понедельникам в 09:00** собирает черновик недельного отчёта с выводами LLM и отправляет его таргетологу в Telegram.
4. **Принимает лиды** с сайтов, Tilda, квизов и из лид-форм Meta (замена Albato / ApiX-Drive): записывает их в лист `Лиды` и присылает карточку лида в Telegram. Подробнее — в разделе [Приём лидов](#приём-лидов-сайты-tilda-квизы-meta-lead-ads).

Плюс **веб-панель** на http://localhost:8000: статус, ручной запуск задач, результаты, история запусков, отправленные сообщения, проекты.

Стек: Python 3.12, FastAPI, APScheduler, httpx, gspread, OpenAI SDK (любой совместимый API), SQLite. Фронтенд — одна HTML-страница без сборки, отдаётся тем же процессом.

---

## Быстрый старт (mock-режим, без ключей)

```bash
cp .env.example .env          # там уже MOCK_MODE=true
docker compose up --build -d
```

Откройте http://localhost:8000 — это веб-панель: кнопки запуска трёх задач, результаты, история и сообщения, которые ушли бы в Telegram.

То же самое через API:

```bash
curl -X POST localhost:8000/run/rnp      # синк РНП (повторный вызов обновит те же строки)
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
* ключ строки — колонка `Дата`. Если дата уже есть, строка обновляется, иначе добавляется после последней заполненной даты (повторный синк не создаёт дублей). Если под данными стоит, например, строка «Итого» с формулами, она не затирается: новая дата пишется в первую строку, где все наши колонки пусты;
* по умолчанию синк перезаписывает последние `RNP_LOOKBACK_DAYS` дней (3). Meta досчитывает конверсии задним числом, а CRM дописывает оплаты позже, поэтому цифры за позавчера ещё могут поменяться. Кроме того, день, пропущенный из-за сбоя, дозаполнится сам. Снимок статусов кабинета («Активные кампании», «Отклонённые объявления») пишется только в самый свежий день, история не перезаписывается;
* если CRM недоступна, обновляются только колонки Meta: ранее записанная выручка не стирается;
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

`crm_type: none` (значение по умолчанию) — CRM-колонки остаются пустыми. `mock` — фейковые данные, **только при `MOCK_MODE=true`**: в боевом режиме проект с `crm_type: mock` получит предупреждение, а CRM-ячейки в таблице клиента останутся нетронутыми, без выдуманной выручки.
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

## Модули на проект (`features`)

У каждого проекта можно включать и выключать отдельные модули, не трогая других клиентов:

```yaml
  - project_id: beauty_spb
    # ...
    features:
      rnp: true            # автозаполнение РНП (08:00 и /run/rnp)
      alerts: true         # алерты в Telegram (каждые 2 ч и /run/alerts)
      weekly_report: false # недельный черновик отчёта (Пн 09:00 и /run/report)
      leads_webhook: true  # приём лидов /webhooks/lead и /webhooks/meta
```

* **Блок необязателен.** Если его нет (или он пустой), включены все модули: поведение такое же, как до появления флагов. Можно указать только то, что выключаете, например `features: {weekly_report: false}`.
* **Опечатка — ошибка при старте.** Например, `weekly_reports: false` остановит сервис с понятной ошибкой, а не оставит модуль молча включённым.
* **`rnp`, `alerts`, `weekly_report` = `false`:** проект пропускается и при запуске по расписанию, и при ручном `/run/*` (в том числе с `?project_id=`). В ответе он попадает в `"skipped": {"<project_id>": "feature disabled"}`, в лог пишется `skipped (feature disabled)`, остальные проекты обрабатываются как обычно.
* **`leads_webhook` = `false`:** вебхуки отвечают **HTTP 200** `{"status": "disabled", "project_id": "..."}`. Лид не пишется в лист «Лиды», не отправляется в Telegram и не сохраняется в `processed_leads`. Код 200 выбран сознательно: на 4xx/5xx Tilda и Meta повторяют доставку, и выключенный проект получал бы бесконечные ретраи. **Лиды, пришедшие при выключенном модуле, сервис не хранит** — они остаются только у источника (журнал заявок Tilda, Lead Center в Meta). Если модуль включить обратно, новые лиды снова принимаются, а пропущенные дублями не считаются. Секрет (`webhook_secret`) и подпись Meta проверяются и при выключенном модуле, поэтому статус `disabled` без секрета не узнать. Верификация вебхука Meta (`GET … hub.challenge`) работает всегда, так что вебхук можно настроить заранее.
* Флаги видны в веб-панели (бейджи у проекта, только для наглядности; меняются в `projects.yaml`), в `GET /projects` и в `GET /health`.
* `projects.yaml` перечитывается при каждом запуске задачи и каждом вебхуке, поэтому изменение флага применяется без перезапуска.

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

## Приём лидов (сайты, Tilda, квизы, Meta Lead Ads)

Модуль `app/webhooks.py` принимает заявки и для каждой:

1. **Проверяет дубль** по `external_id` в `state.db` (таблица `processed_leads`, уникальный ключ `project_id + external_id`). Дубль → ответ `{"status": "duplicate"}`, без записи в таблицу и без сообщения.
2. **Дописывает строку** в отдельный лист `Лиды` (`leads_sheet_tab_name`) той же таблицы проекта. Лист РНП модуль не читает и не меняет. Колонки: `Дата/время, Имя, Телефон, Источник, UTM Source, UTM Medium, UTM Campaign, UTM Content, UTM Term, fbclid, Комментарий, External ID`. Как и в РНП, колонки ищутся по заголовкам: свои колонки справа (статус, менеджер, формулы) не затираются.
3. **Отправляет карточку лида** в `telegram_chat_id` проекта.

Как это устроено надёжно:
* дубль проверяется атомарно (`INSERT OR IGNORE`), поэтому два одинаковых вебхука, пришедших одновременно, дадут одну строку;
* если таблица недоступна, лид **не** помечается обработанным и сервис отвечает 500: отправитель (Tilda, Meta) повторит доставку и лид не потеряется;
* если не отправилось сообщение в Telegram, лид всё равно записан (в ответе будет `"telegram": "failed"`);
* данные пишутся в таблицу «как есть» (RAW): `=HYPERLINK(...)` из формы не станет формулой, а `+7…` не превратится в число;
* дописывание строки выполняется под блокировкой, поэтому параллельные заявки не перезаписывают друг друга;
* в `MOCK_MODE` лист — локальный JSON, Telegram — `outbox`; в `DRY_RUN` в таблицу ничего не пишется, дубли не фиксируются, карточка уходит в `outbox`.

Если у проекта `features.leads_webhook: false`, вебхуки отвечают `{"status": "disabled"}` и ничего не записывают (см. «Модули на проект»).

Эндпоинты вебхуков **не требуют** `X-API-Key`: их вызывают внешние сервисы. Защищайте их `webhook_secret` и подписью Meta (см. ниже).

### Настройка проекта

```yaml
  - project_id: dental_msk
    # ...
    leads_sheet_tab_name: "Лиды"                  # по умолчанию «Лиды»; не может совпадать с листом РНП
    webhook_secret: ${WEBHOOK_SECRET_DENTAL}       # секрет для сайтов (настоятельно рекомендуется)
    meta_verify_token: ${META_VERIFY_TOKEN_DENTAL} # Verify Token вебхука Meta
    meta_page_id: "102030405060708"                # ID страницы Facebook (для общего вебхука)
    # meta_page_access_token: ${META_PAGE_TOKEN_DENTAL}  # если общий токен не видит лиды страницы
```

### Сайт, Tilda, квиз: `POST /webhooks/lead/{project_id}`

Принимает JSON или `application/x-www-form-urlencoded` (так шлёт Tilda). Поля (регистр не важен):

| Поле | Синонимы | |
|---|---|---|
| `external_id` | `tranid` (Tilda), `lead_id`, `request_id` | если нет — `auto-<хэш(телефон + дата)>`: один телефон в течение суток (по `TZ`) считается дублем; `8 999…` и `+7 999…` — один и тот же номер |
| `name` | `Name`, `имя`, `fio`, `full_name` | нужен `name` или `phone` |
| `phone` | `Phone`, `телефон`, `tel`, `phone_number` | цифры нормализуются: `+7 (999) 123-45-67` → `+79991234567` |
| `source` | `formname` | по умолчанию `Сайт` |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `fbclid` | | |
| `comment` | `message`, `комментарий` | |

Все остальные поля формы (ответы квиза, email и т. п.) переносятся в «Комментарий» в виде `поле: значение`.

Секрет передаётся одним из способов: заголовком `X-Webhook-Secret`, параметром `?secret=` в URL или полем `secret` в теле. В логах сервера `secret=` маскируется.

Пример со своего сайта или квиза:

```bash
curl -X POST "https://ВАШ-ДОМЕН/webhooks/lead/dental_msk" \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Secret: СЕКРЕТ" \
  -d '{"name":"Анна","phone":"+7 999 123-45-67","source":"Квиз","utm_source":"facebook","utm_campaign":"winter","comment":"Перезвонить после 18:00"}'
```

Ответ: `{"status":"ok","external_id":"auto-…","row":2,"telegram":"sent"}`, а при повторе — `{"status":"duplicate",...}`.

**Tilda:** Настройки сайта → Формы → Webhook → адрес `https://ВАШ-ДОМЕН/webhooks/lead/dental_msk?secret=СЕКРЕТ`, затем подключите вебхук к нужным формам. Тестовый запрос Tilda (`test=test`) получает ответ `{"status":"test_ok"}`, а `tranid` заявки используется как `external_id`. Если UTM-метки приходят отдельными полями `utm_*`, они подхватываются автоматически. Проверьте это тестовой заявкой: в зависимости от настроек Tilda метки могут приходить внутри поля `COOKIES`, которое сервис не разбирает.

Пример запроса в формате Tilda:

```bash
curl -X POST "https://ВАШ-ДОМЕН/webhooks/lead/dental_msk?secret=СЕКРЕТ" \
  --data-urlencode "Name=Анна" --data-urlencode "Phone=+7 999 123-45-67" \
  -d "tranid=1234567:89&formname=Заявка&utm_source=facebook"
```

### Meta Lead Ads: вебхук `leadgen`

1. В [приложении Meta](https://developers.facebook.com/apps) → **Webhooks** → объект **Page** → **Subscribe to this object**:
   * **Callback URL** — `https://ВАШ-ДОМЕН/webhooks/meta/dental_msk` (на один проект) или `https://ВАШ-ДОМЕН/webhooks/meta` (общий, см. ниже);
   * **Verify Token** — значение `meta_verify_token` проекта (для общего адреса — `META_VERIFY_TOKEN`). Meta отправит `GET` с `hub.challenge`, сервис вернёт его в ответ;
   * подпишитесь на поле **leadgen**.
2. Подпишите приложение на страницу: в [Graph API Explorer](https://developers.facebook.com/tools/explorer/) с токеном страницы выполните `POST /{page_id}/subscribed_apps?subscribed_fields=leadgen`.
3. Токену (`META_ACCESS_TOKEN` системного пользователя или `meta_page_access_token`) нужны права `leads_retrieval`, `pages_manage_metadata`, `pages_show_list` и доступ к странице. По `leadgen_id` из вебхука сервис запрашивает сам лид через Graph API.
4. Пропишите `META_APP_SECRET` (App Secret приложения): тогда каждый вебхук проверяется по подписи `X-Hub-Signature-256`, а поддельные запросы получают 403. Даже без секрета подделать данные лида нельзя, потому что они берутся из Graph API, а не из тела запроса. Но с секретом надёжнее.
5. Проверьте настройку через [Lead Ads Testing Tool](https://developers.facebook.com/tools/lead-ads-testing).

Как поля лида Meta раскладываются по колонкам: `full_name` (или `first_name` + `last_name`) → Имя, `phone_number` → Телефон, «Meta Lead Ads · форма <id>» → Источник, `facebook` / `lead_ads` → UTM Source / Medium, кампания / объявление / группа → UTM Campaign / Content / Term, остальные ответы формы (email, вопросы) → Комментарий, `meta:<leadgen_id>` → External ID. Если Meta повторит доставку, повтор отсеется как дубль.

**Один адрес или по проекту?** У приложения Meta один Callback URL на объект Page. Если все страницы клиентов подключены к одному приложению агентства, используйте общий `/webhooks/meta`: проект определяется по `page_id` (поле `meta_page_id`). Адрес `/webhooks/meta/{project_id}` подходит, когда у проекта своё приложение.

В `MOCK_MODE` Graph API не вызывается: лид берётся прямо из тестового JSON (`field_data` внутри `value` события или «голый» объект лида):

```bash
curl -X POST "localhost:8000/webhooks/meta/dental_msk" -H "Content-Type: application/json" -d '{
  "object":"page","entry":[{"id":"102030405060708","changes":[{"field":"leadgen","value":{
    "leadgen_id":"444555666","form_id":"777","campaign_name":"Лиды | Зима",
    "field_data":[{"name":"full_name","values":["Мария"]},{"name":"phone_number","values":["+79001112233"]}]}}]}]}'
```

**Нужен HTTPS.** Meta и Tilda шлют вебхуки только на публичный HTTPS-адрес. Поставьте перед сервисом reverse-proxy с сертификатом (Caddy, nginx + certbot) и пробросьте наружу только пути `/webhooks/*`, а панель и `/run/*` оставьте закрытыми.

## API

| Метод | Описание |
|---|---|
| `GET /health` | статус, режимы, ближайшие запуски по расписанию, результаты последних прогонов |
| `POST /run/rnp?date=YYYY-MM-DD&project_id=...` | синк РНП (по умолчанию за вчера; параметр `date` — для дозаливки) |
| `POST /run/alerts?project_id=...` | проверка алертов |
| `POST /run/report?end_date=YYYY-MM-DD&project_id=...` | черновик отчёта (неделя, заканчивающаяся `end_date`, по умолчанию вчера) |
| `GET /outbox?limit=20` | последние исходящие сообщения |
| `GET /runs?limit=30` | история запусков со сводкой |
| `GET /projects` | проекты из `projects.yaml` **без секретов** (только «токен задан / не задан») |
| `GET /` | веб-панель |
| `POST /webhooks/lead/{project_id}` | лид с сайта / Tilda / квиза (см. «Приём лидов») |
| `GET`, `POST /webhooks/meta/{project_id}` | верификация и события `leadgen` Meta Lead Ads для проекта |
| `GET`, `POST /webhooks/meta` | общий вебхук Meta, проект определяется по `meta_page_id` |

Ответ: `{"job", "run_id", "status": "ok|partial|error", "result": {...по проектам..., "errors": {...}}}`. Ошибка одного проекта не останавливает остальные (статус `partial`). HTTP 500 возвращается, только если упало всё; HTTP 409 — если задача уже выполняется; HTTP 404 — неизвестный `project_id`.

`/health` всегда отвечает HTTP 200 (это проверка «процесс жив» для Docker), а в поле `status` пишет `degraded`, если последний прогон какой-то задачи завершился ошибкой. В поле `projects` — сводка по активным проектам: сколько их и у скольких включён каждый модуль (`enabled_by_feature`). Список проектов с их флагами добавляется, если `API_TOKEN` не задан или передан верный `X-API-Key`. Секретов, токенов и ID таблиц в `/health` нет.

Если задан `API_TOKEN`, эндпоинты `/run/*`, `/runs`, `/projects` и `/outbox` требуют заголовок `X-API-Key`. Веб-панель спросит ключ и сохранит его в браузере. Сама страница и `/health` данных клиентов не содержат. **Не выставляйте порт 8000 в интернет без `API_TOKEN`** (или закройте его файрволом и оставьте доступ только через localhost/VPN). В `/outbox` лежат карточки лидов с телефонами. В боевом режиме без `API_TOKEN` (и без `META_APP_SECRET` при включённом приёме лидов) сервис пишет предупреждение в лог при старте.

## Расписание

Часовой пояс задаётся в `TZ`:

```env
RNP_CRON=0 8 * * *
ALERTS_INTERVAL_MINUTES=120
REPORT_CRON=0 9 * * mon      # дни недели — именами! В APScheduler 0 = понедельник
SCHEDULER_ENABLED=true
```

Планировщик работает внутри процесса, поэтому запускайте **ровно один** экземпляр с одним воркером uvicorn (так настроено в Dockerfile).

После старта:
* первая проверка алертов — через минуту, дальше по интервалу;
* если контейнер лежал в момент планового запуска (перезагрузка сервера, деплой), пропущенный синк РНП (до 7 дней назад) и недельный отчёт (до 24 часов назад) догоняются через 30 секунд после старта. На самом первом запуске отчёт не догоняется, чтобы новый деплой не разослал отчёты сам; синк РНП — да.

## Сквозная аналитика и Meta Conversions API (CAPI)

По умолчанию флаги `features.attribution` и `features.capi` выключены (`false`), чтобы не менять поведение существующих проектов.

### Настройка проекта в `projects.yaml`

```yaml
  - project_id: dental_msk
    # ...
    meta_pixel_id: "123456789012345"
    meta_waba_id: "123456789012345"          # ID аккаунта WhatsApp Business: без него события WhatsApp не отправляются
    meta_ig_account_id: "17841400000000000"   # ID бизнес-аккаунта Instagram, для событий из директа
    # meta_ig_dataset_id: "..."              # если у Instagram отдельный датасет
    capi_access_token: ${CAPI_TOKEN_DENTAL}   # опционально (иначе META_ACCESS_TOKEN)
    capi_test_event_code: "TEST12345"        # код из Meta Events Manager → Test Events
    features:
      attribution: true
      capi: true
```

Квалифицированный лид из переписки уходит как `LeadSubmitted`. Другое название задаёт `CAPI_WHATSAPP_QUALIFIED_EVENT=QualifiedLead` или поле проекта `capi_whatsapp_qualified_event`.

События из директа Instagram уходят с ID пользователя (IGSID) и ID бизнес-аккаунта; токену нужно право `instagram_manage_events`. Переписка Instagram через Wazzup такого ID не даёт.

Если метки переписки нет (нет `ctwa_clid` у WhatsApp или ID у Instagram), но есть телефон, событие уходит как событие CRM (`action_source: system_generated`).

### Проверка через `test_event_code` в Meta Events Manager

1. Откройте **Meta Events Manager → выберите Pixel → вкладка Test Events**.
2. Скопируйте код вида `TEST12345` и укажите его в `capi_test_event_code` (в боевом режиме перед продакшеном удалите или оставьте пустым).
3. Для безопасной проверки без отправки в Meta используйте `DRY_RUN=true` (payload формируется, валидируется и пишется в `conversion_deliveries` со статусом `dry_run`).
4. Запустите синхронизацию и проверьте сводку ROMI:
   ```bash
   curl -X POST "http://localhost:8000/run/capi-sync?project_id=dental_msk"
   curl "http://localhost:8000/attribution/summary?project_id=dental_msk"
   ```
5. В режиме `MOCK_MODE=false` и `DRY_RUN=false` события `Lead` (сайт, CRM) / `LeadSubmitted` (переписка) / `Purchase` с хэшированным `user_data` (SHA-256) появятся во вкладке **Test Events** в течение нескольких секунд.

### Мост атрибуции из `agent-web` (`POST /webhooks/wa-ig/{project_id}`)

Вебхуки WhatsApp Cloud API и Instagram Messaging API в `agent-web` извлекают рекламные метаданные (`referral`, `ctwa_clid`, `ad_id`) и асинхронно отправляют нормализованное событие в `cool-traffic-mvp`.

* **Эндпоинт:** `POST /webhooks/wa-ig/{project_id}`
* **Обязательный заголовок:** `X-API-Key: <API_TOKEN>` (без заданного `API_TOKEN` или при несовпадении ключа эндпоинт возвращает `403`).
* **Формат payload (JSON):**

```json
{
  "event_id": "wa:wamid.123",
  "project_id": "dental_msk",
  "source": "whatsapp",
  "event_type": "inbound_message",
  "platform_user_id": "77011234567",
  "phone": "77011234567",
  "ad_id": "1202000000001",
  "campaign_id": "camp_1",
  "ctwa_clid": "ctwa_abc_999",
  "source_id": "1202000000001",
  "timestamp": "2026-12-21T00:00:00.000Z",
  "raw_referral": { "source_type": "ad", "headline": "Скидка 20%" }
}
```

* **Переменные окружения:**
  * В `agent-web`:
    * `COOL_TRAFFIC_URL` — базовый URL сервиса (например, `http://cool-traffic:8000`); если не задан, мост неактивен.
    * `COOL_TRAFFIC_ENABLED` — временный глобальный тумблер (`false` / `0` отключает отправку без удаления URL). *Задел под следующий PR: переход с env-тумблера на per-tenant сущность `WorkspaceModule` (`workspace_id` + `module_key`).*
    * `COOL_TRAFFIC_PROJECT_ID` — идентификатор проекта в `projects.yaml` (по умолчанию `default`).
    * `COOL_TRAFFIC_API_KEY` — ключ, передаваемый в заголовке `X-API-Key`.
  * В `cool-traffic-mvp`:
    * `API_TOKEN` — серверный ключ для проверки `X-API-Key`.
* **Идемпотентность и обогащение телефона:**
  * Повторная доставка с тем же `event_id` возвращает `{"status": "duplicate"}` без дублирования в `attribution_events`.
  * Если в первом событии (`inbound_message`) из Instagram телефона не было, а в последующем (`lead_captured`) телефон появился, `phone_hash` дозаписывается в предыдущие события того же диалога без перезатирания уже существующего значения.
  * Для `whatsapp` / `instagram` CAPI-события формируются с `action_source="business_messaging"`, `messaging_channel` и `user_data.ctwa_clid`.

* **Что уходит в Meta:** `inbound_message` и `lead_captured` сохраняются только для атрибуции. `Lead` отправляется один раз на клиента по событию `qualified_lead`, `Purchase` один раз по событию `purchase`. Исключение: `lead_captured` с источником `web` (квиз в режиме «все заявки») отправляется сразу, но тоже один раз. Если клиент стал квалифицированным позже 7 дней после первого обращения, `Lead` не отправляется.

### Экран «Реклама» (`GET /analytics/ads`)

Кампании, группы и объявления Meta за период вместе с квал. лидами, продажами и ROAS. Параметры: `project_id`, `workspace_id`, `date_from`, `date_to`, `refresh=true` (мимо пятиминутного кеша Meta).

* **Валюта.** Расход пересчитывается из валюты кабинета в тенге по курсу на последний день периода: сначала `FX_RATES_KZT` (например, `USD=520.5,RUB=5.8`), иначе официальный курс Нацбанка РК (`nationalbank.kz`, нужен исходящий доступ). Если курса нет, проект не попадает в итоги, а причина видна в `errors`. По тому же правилу считаются `/analytics/dashboard` и `/analytics/creatives`.
* **Привязка.** Группа и кампания для заявки находятся по `ad_id`. Заявки без рекламной метки в итоги не входят и показаны отдельно в `other`.
* **Период.** Продажи относятся к дате обращения лида, а не к дате оплаты.

## Локальная разработка и тесты

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest -q
MOCK_MODE=true SCHEDULER_ENABLED=false uvicorn app.main:app --reload
```

Тесты проверяют в mock-режиме все три эндпоинта, идемпотентность РНП, антиспам алертов, сохранность чужих колонок и строки «Итого», сохранность выручки при сбое CRM, изоляцию проверок алертов, скрытие секретов в `/projects`, `API_TOKEN`, расчёт пропущенного запуска и подсчёт лидов без задвоения. `tests/test_features.py` проверяет флаги модулей: обратную совместимость без блока `features`, пропуск проекта в РНП, алертах и отчётах (вручную и по расписанию), выключенный приём лидов, опечатку в конфиге и сводку в `/health`. Отдельно `tests/test_webhooks.py` проверяет приём лидов: JSON и формат Tilda, защиту от дублей (по `external_id` и по телефону), секрет, подпись и верификацию Meta, общий вебхук по `page_id`, запись RAW, откат при сбое таблицы и `DRY_RUN`. `tests/test_audit.py` — регрессии по итогам аудита: mock-CRM не попадает в боевую таблицу, снимок статусов не пишется в старые дни, ошибки вебхука не раскрывают внутренние детали, `8…`/`+7…` — один телефон, блокировка на вкладку таблицы, предупреждения при старте.

## Структура

```
app/
  main.py          FastAPI + APScheduler, лог запусков, блокировки от параллельных прогонов, догоняющие запуски
  static/index.html  веб-панель (без сборки и внешних зависимостей)
  config.py        .env + projects.yaml (валидация pydantic, подстановка ${VAR})
  storage.py       SQLite: runs, alert_log (антиспам), outbox
  collectors/meta.py   Insights, статусы кабинета/кампаний/объявлений, почасовая статистика
  collectors/crm.py    Altegio / amoCRM
  sheets.py        upsert строки РНП по дате, чтение агрегатов
  rnp.py           задача sync_rnp
  alerts.py        правила алертов + антиспам + отправка
  reporter.py      недельные факты → LLM → Telegram
  webhooks.py      приём лидов: сайт / Tilda / квиз / Meta Lead Ads → лист «Лиды» + Telegram
  notifier.py      Telegram Bot API (разбивка длинных сообщений, ретраи на 429)
  mock_data.py     фейковые данные для MOCK_MODE
```

## Что сознательно не входит в MVP

Сквозная аналитика до креатива, Meta Conversions API, очереди задач, RBAC и мультиинстанс.

## Что проверить при первом боевом запуске

В `DRY_RUN=true` прогоните `/run/rnp` и `/run/alerts` по одному проекту (`?project_id=...`) и сверьте цифры с Ads Manager и CRM. Особенно:

* какие `lead_action_types` считаются лидом у конкретного клиента;
* в Altegio: какие записи считать «оплатой» (сейчас это `attendance = 1`) и подходит ли поле `cost` для выручки;
* в amoCRM: нужен ли фильтр по воронке (`crm_pipeline_id`);
* приём лидов: отправьте тестовую заявку из Tilda или квиза и проверьте, в каких полях приходят UTM-метки; для Meta проверьте настройку через Lead Ads Testing Tool;
* алерт «нет лидов» опирается на почасовую разбивку Meta (`hourly_stats_aggregated_by_advertiser_time_zone`). Сверьте, что лиды в ней совпадают с дневной статистикой для типа лида клиента.
