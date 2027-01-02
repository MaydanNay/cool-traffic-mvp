-- Идемпотентная миграция для раздела «Управление командой» и Telegram-трекера задач

ALTER TABLE "TenantUser" ADD COLUMN IF NOT EXISTS "telegramUsername" TEXT;
ALTER TABLE "TenantUser" ADD COLUMN IF NOT EXISTS "telegramUserId" TEXT;
ALTER TABLE "TenantUser" ADD COLUMN IF NOT EXISTS "targetDeals" INTEGER;
ALTER TABLE "TenantUser" ADD COLUMN IF NOT EXISTS "targetWon" INTEGER;

CREATE INDEX IF NOT EXISTS "TenantUser_workspaceId_telegramUsername_idx"
  ON "TenantUser"("workspaceId", "telegramUsername");

ALTER TABLE "CrmTask" ADD COLUMN IF NOT EXISTS "lastReminderSentAt" TIMESTAMP(3);
ALTER TABLE "CrmTask" ADD COLUMN IF NOT EXISTS "escalationSentAt" TIMESTAMP(3);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'TaskDraftStatus') THEN
    CREATE TYPE "TaskDraftStatus" AS ENUM ('pending', 'confirmed', 'cancelled', 'expired');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "TaskDraft" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL DEFAULT 'default',
  "chatId" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "rawText" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "assigneeUserId" TEXT,
  "assigneeHandle" TEXT,
  "dueAt" TIMESTAMP(3),
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "needsClarification" BOOLEAN NOT NULL DEFAULT false,
  "status" "TaskDraftStatus" NOT NULL DEFAULT 'pending',
  "confirmedTaskId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "TaskDraft_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TaskDraft_workspaceId_chatId_messageId_key"
  ON "TaskDraft"("workspaceId", "chatId", "messageId");

CREATE INDEX IF NOT EXISTS "TaskDraft_workspaceId_status_expiresAt_idx"
  ON "TaskDraft"("workspaceId", "status", "expiresAt");
