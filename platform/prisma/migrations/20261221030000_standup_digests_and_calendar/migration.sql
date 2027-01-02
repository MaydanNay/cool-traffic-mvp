-- AlterTable CrmTask
ALTER TABLE "CrmTask" ADD COLUMN IF NOT EXISTS "externalCalendarEventId" TEXT;
ALTER TABLE "CrmTask" ADD COLUMN IF NOT EXISTS "externalCalendarId" TEXT;

-- CreateTable StandupDigest
CREATE TABLE IF NOT EXISTS "StandupDigest" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "digestType" TEXT NOT NULL,
    "periodFrom" TIMESTAMP(3) NOT NULL,
    "periodTo" TIMESTAMP(3) NOT NULL,
    "generatedById" TEXT,
    "payloadJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StandupDigest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "StandupDigest_workspaceId_createdAt_idx" ON "StandupDigest"("workspaceId", "createdAt");
