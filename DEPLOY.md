# Развёртывание полного стека Cool Traffic

Этот репозиторий содержит полный самодостаточный стек **Cool Traffic** (бренд и синий акцент):
- **`agent-web`** (`./platform`) — веб-панель управления рекламой: Кампании, Пульт, Аналитика и CAPI, AI-аудит, Квизы, тема День/Ночь;
- **`cool-traffic`** (корень репозитория) — Python-движок: планировщик (РНП, алерты, недельные отчёты, `capi_sync`, `playbooks`), Meta Ads, CRM, Google Sheets/Drive, Telegram и входящие вебхуки;
- **`db`** — PostgreSQL 16 (данные панели и модулей);
- **`bootstrap`** — одноразовая инициализация миграций Prisma и включённых модулей (`ads,analytics`);
- **`caddy`** — автоматический HTTPS (Let's Encrypt) и маршрутизация (`/webhooks/*` и `/onboarding/brief` → `cool-traffic`, остальное → `agent-web`, `/` → `/ads`).

---

## 1. Требования к серверу

- Ubuntu 22.04+ / Debian 12+, минимум 2 vCPU и 4 ГБ RAM (рекомендуется 4 ГБ+ на время сборки Next.js).
- Установлены `docker`, плагин `docker compose` (v2), `python3` и `openssl`.
- Открыты порты `80/tcp`, `443/tcp`, `443/udp`.
- A-запись домена (например, `traffic.cooltraffic.kz`) направлена на IP сервера.

---

## 2. Первичная установка

```bash
git clone https://github.com/MaydanNay/cool-traffic-mvp.git
cd cool-traffic-mvp
chmod +x deploy-stack.sh
./deploy-stack.sh
```

При первом запуске скрипт создаст `stack.env` из `stack.env.example`. Заполните:
- `CLIENT_DOMAIN` и `AGENT_PUBLIC_URL` (ваш домен);
- `AGENT_ADMIN_EMAIL` и `AGENT_ADMIN_PASSWORD` (вход в панель);
- ключи интеграций (`META_ACCESS_TOKEN`, `META_APP_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_DEFAULT_CHAT_ID`, `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`).

Заполните `projects.yaml` своими проектами и при использовании Google Sheets/Drive положите файл сервисного аккаунта в `./secrets/service_account.json`.

Запустите повторно:
```bash
./deploy-stack.sh
```

Скрипт сам сгенерирует внутренние секреты (`POSTGRES_PASSWORD`, `JWT_SECRET`, `AGENT_ADMIN_SESSION_SECRET`, `COOL_TRAFFIC_API_KEY`), соберёт образы, применит миграции и поднимет все контейнеры.

---

## 3. Проверки после запуска

```bash
docker compose -f docker-compose.stack.yml --env-file stack.env ps
curl -s https://<ваш-домен>/api/health
curl -sI https://<ваш-домен>/
curl -s https://<ваш-домен>/webhooks/meta
```

- `/api/health` отвечает `200` (`{"ok":true,"db":"ok"}`).
- `/` перенаправляет (`302`) на `/ads`.
- `/docs`, `/redoc`, `/openapi.json` закрыты (`404`).

---

## 4. Обновление

```bash
git pull --ff-only origin main
./deploy-stack.sh
```

Не запускайте `docker compose down -v` — в Docker-томах хранятся база Postgres (`ct_pg_data`), SQLite движка рекламы (`ct_data`) и сертификаты Caddy (`caddy_data`).
