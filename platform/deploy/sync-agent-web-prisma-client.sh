#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "${1:-/app}" && pwd)"
APP="${ROOT}/agent-web"

cd "${ROOT}"

if [ ! -f prisma/schema.prisma ]; then
  echo "[prisma] schema not found at ${ROOT}/prisma/schema.prisma" >&2
  exit 1
fi

echo "[prisma] Generating client at repo root..."
npm exec prisma generate

if [ ! -d node_modules/.prisma/client ]; then
  echo "[prisma] Generated client missing at ${ROOT}/node_modules/.prisma/client" >&2
  exit 1
fi

mkdir -p "${APP}/node_modules/.prisma"
mkdir -p "${APP}/node_modules/@prisma"
rm -rf "${APP}/node_modules/.prisma/client"
cp -r "${ROOT}/node_modules/.prisma/client" "${APP}/node_modules/.prisma/client"
rm -rf "${APP}/node_modules/@prisma/client"
cp -r "${ROOT}/node_modules/@prisma/client" "${APP}/node_modules/@prisma/client"

echo "[prisma] Synced client to ${APP}/node_modules/.prisma/client"
