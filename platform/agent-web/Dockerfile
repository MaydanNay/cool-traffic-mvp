# Multi-stage production-образ agent-web (build context — корень репозитория).
FROM node:22-bookworm-slim AS builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Корневые зависимости и генерация Prisma-клиента (postinstall вызывает prisma generate).
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# Скрипт синхронизации нужен для postinstall в agent-web/package.json.
COPY deploy/sync-agent-web-prisma-client.sh ./deploy/sync-agent-web-prisma-client.sh
RUN chmod +x ./deploy/sync-agent-web-prisma-client.sh

COPY agent-web/package.json agent-web/package-lock.json ./agent-web/
RUN cd /app/agent-web && npm ci --no-audit --no-fund
RUN bash /app/deploy/sync-agent-web-prisma-client.sh /app

COPY agent-web ./agent-web
COPY deploy/client/scripts/bootstrap-client.mjs ./deploy/client/scripts/bootstrap-client.mjs

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build

RUN cd /app/agent-web && npm run build

# Финальный образ без лишних исходников сборки.
# poppler-utils и tesseract: распознавание сканов в Базе знаний.
FROM node:22-bookworm-slim AS runner

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates curl \
  poppler-utils tesseract-ocr tesseract-ocr-rus tesseract-ocr-kaz tesseract-ocr-eng \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Корневой пакет с Prisma CLI нужен для `prisma migrate deploy` в bootstrap-client.mjs.
COPY --from=builder --chown=node:node /app/package.json /app/prisma.config.ts ./
COPY --from=builder --chown=node:node /app/prisma ./prisma
COPY --from=builder --chown=node:node /app/node_modules ./node_modules

COPY --from=builder --chown=node:node /app/agent-web/package.json ./agent-web/package.json
COPY --from=builder --chown=node:node /app/agent-web/next.config.ts ./agent-web/next.config.ts
COPY --from=builder --chown=node:node /app/agent-web/public ./agent-web/public
COPY --from=builder --chown=node:node /app/agent-web/.next ./agent-web/.next
COPY --from=builder --chown=node:node /app/agent-web/node_modules ./agent-web/node_modules

COPY --from=builder --chown=node:node /app/deploy/client/scripts/bootstrap-client.mjs ./deploy/client/scripts/bootstrap-client.mjs

ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3003 \
    NEXT_TELEMETRY_DISABLED=1

USER node
WORKDIR /app/agent-web

EXPOSE 3003

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3003/api/health || exit 1

CMD ["./node_modules/.bin/next", "start", "-p", "3003", "-H", "0.0.0.0"]
