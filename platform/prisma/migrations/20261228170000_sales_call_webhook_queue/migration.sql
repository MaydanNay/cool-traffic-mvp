-- Идемпотентная миграция для Этапа 2 AI-аудита звонков: очередь вебхука и ретраи.
ALTER TABLE "SalesCallAudit" ADD COLUMN IF NOT EXISTS "recordingUrl" TEXT;
ALTER TABLE "SalesCallAudit" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SalesCallAudit" ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "SalesCallAudit_status_nextAttemptAt_idx"
    ON "SalesCallAudit"("status", "nextAttemptAt");

CREATE INDEX IF NOT EXISTS "SalesCallAudit_workspaceId_source_externalCallId_idx"
    ON "SalesCallAudit"("workspaceId", "source", "externalCallId");
