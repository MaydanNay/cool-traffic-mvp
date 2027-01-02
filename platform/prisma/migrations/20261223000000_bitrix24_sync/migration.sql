-- Идемпотентная миграция для интеграции с Битрикс24

ALTER TYPE "AgentChannel" ADD VALUE IF NOT EXISTS 'bitrix24';

CREATE TABLE IF NOT EXISTS "BitrixSyncState" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BitrixSyncState_pkey" PRIMARY KEY ("key")
);

CREATE TABLE IF NOT EXISTS "BitrixUser" (
    "id" TEXT NOT NULL,
    "bitrixUserId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "isExcluded" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BitrixUser_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BitrixUser_bitrixUserId_key" ON "BitrixUser"("bitrixUserId");
