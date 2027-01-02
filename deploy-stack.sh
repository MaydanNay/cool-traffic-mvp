#!/usr/bin/env bash
# Запуск и обновление полного стека Cool Traffic (веб-панель + cool-traffic + Postgres + Caddy).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

ENV_FILE="${ENV_FILE:-stack.env}"
COMPOSE_FILE="docker-compose.stack.yml"

if [ ! -f "$ENV_FILE" ]; then
  cp stack.env.example "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "Создан файл $ENV_FILE из шаблона stack.env.example."
  echo "Заполните CLIENT_DOMAIN, AGENT_ADMIN_EMAIL, AGENT_ADMIN_PASSWORD и ключи интеграций, затем запустите ./deploy-stack.sh снова."
  exit 1
fi

chmod 600 "$ENV_FILE"

gen_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 24
  else
    python3 -c "import secrets; print(secrets.token_hex(24))"
  fi
}

ensure_env_value() {
  local key="$1"
  local current=""
  current="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d'=' -f2- || true)"
  if [ -z "$current" ]; then
    local val
    val="$(gen_secret)"
    if grep -qE "^${key}=" "$ENV_FILE"; then
      python3 - "$ENV_FILE" "$key" "$val" <<'PY'
import sys
path, key, val = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(path, encoding="utf-8").read().splitlines(True)
out = []
replaced = False
for line in lines:
    if line.startswith(key + "=") and not replaced:
        out.append(f"{key}={val}\n")
        replaced = True
    else:
        out.append(line)
open(path, "w", encoding="utf-8").writelines(out)
PY
    else
      printf '\n%s=%s\n' "$key" "$val" >> "$ENV_FILE"
    fi
    echo "[setup] Сгенерирован секрет $key в $ENV_FILE"
  fi
}

get_env_value() {
  grep -E "^${1}=" "$ENV_FILE" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true
}

ensure_env_value "POSTGRES_PASSWORD"
ensure_env_value "JWT_SECRET"
ensure_env_value "AGENT_ADMIN_SESSION_SECRET"
ensure_env_value "COOL_TRAFFIC_API_KEY"

DOMAIN="$(get_env_value "CLIENT_DOMAIN")"
ADMIN_EMAIL="$(get_env_value "AGENT_ADMIN_EMAIL")"
ADMIN_PASSWORD="$(get_env_value "AGENT_ADMIN_PASSWORD")"

if [ -z "$DOMAIN" ] || [ "$DOMAIN" = "traffic.example.kz" ]; then
  echo "Ошибка: укажите реальный домен в CLIENT_DOMAIN внутри $ENV_FILE." >&2
  exit 1
fi
if [ -z "$ADMIN_EMAIL" ] || [ "$ADMIN_EMAIL" = "admin@example.kz" ]; then
  echo "Ошибка: укажите email администратора в AGENT_ADMIN_EMAIL внутри $ENV_FILE." >&2
  exit 1
fi
if [ -z "$ADMIN_PASSWORD" ]; then
  echo "Ошибка: укажите пароль администратора в AGENT_ADMIN_PASSWORD внутри $ENV_FILE." >&2
  exit 1
fi

echo "[deploy] Собираю и запускаю стек Cool Traffic ($DOMAIN)..."
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" up -d --build

echo "[deploy] Проверяю состояние контейнеров..."
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" ps

echo "[deploy] Готово! Проверьте:"
echo "  - Панель:   https://${DOMAIN}/"
echo "  - Health:   https://${DOMAIN}/api/health"
echo "  - Вебхуки:  https://${DOMAIN}/webhooks/meta"
