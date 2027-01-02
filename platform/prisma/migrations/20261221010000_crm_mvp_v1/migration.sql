-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "PipelineStage" AS ENUM ('new', 'in_progress', 'qualified', 'won', 'lost');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "TenantRole" AS ENUM ('admin', 'manager', 'viewer');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- AlterTable Lead
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "workspaceId" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "assignedToId" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "attrSource" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "adId" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "campaignId" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "ctwaClid" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "eventId" TEXT;

-- AlterTable AgentConversation
ALTER TABLE "AgentConversation" ADD COLUMN IF NOT EXISTS "workspaceId" TEXT NOT NULL DEFAULT 'default';

-- CreateTable TenantUser
CREATE TABLE IF NOT EXISTS "TenantUser" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "TenantRole" NOT NULL DEFAULT 'manager',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TenantUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable Deal
CREATE TABLE IF NOT EXISTS "Deal" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "leadId" TEXT NOT NULL,
    "conversationId" TEXT,
    "title" TEXT NOT NULL,
    "stage" "PipelineStage" NOT NULL DEFAULT 'new',
    "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'RUB',
    "assignedToId" TEXT,
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "notes" TEXT,
    "source" TEXT,
    "adId" TEXT,
    "campaignId" TEXT,
    "ctwaClid" TEXT,
    "eventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Deal_pkey" PRIMARY KEY ("id")
);

-- CreateTable DealStageHistory
CREATE TABLE IF NOT EXISTS "DealStageHistory" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "dealId" TEXT NOT NULL,
    "fromStage" "PipelineStage",
    "toStage" "PipelineStage" NOT NULL,
    "changedBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DealStageHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable CrmTask
CREATE TABLE IF NOT EXISTS "CrmTask" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "dealId" TEXT,
    "leadId" TEXT,
    "title" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "assignedToId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable CrmOutbox
CREATE TABLE IF NOT EXISTS "CrmOutbox" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "target" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextRetryAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmOutbox_pkey" PRIMARY KEY ("id")
);

-- Indexes
CREATE UNIQUE INDEX IF NOT EXISTS "Lead_eventId_key" ON "Lead"("eventId");
CREATE INDEX IF NOT EXISTS "Lead_workspaceId_createdAt_idx" ON "Lead"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "Lead_workspaceId_assignedToId_idx" ON "Lead"("workspaceId", "assignedToId");
CREATE INDEX IF NOT EXISTS "Lead_workspaceId_adId_idx" ON "Lead"("workspaceId", "adId");
CREATE INDEX IF NOT EXISTS "AgentConversation_workspaceId_lastMessageAt_idx" ON "AgentConversation"("workspaceId", "lastMessageAt");
CREATE UNIQUE INDEX IF NOT EXISTS "TenantUser_workspaceId_email_key" ON "TenantUser"("workspaceId", "email");
CREATE INDEX IF NOT EXISTS "TenantUser_workspaceId_idx" ON "TenantUser"("workspaceId");
CREATE UNIQUE INDEX IF NOT EXISTS "Deal_eventId_key" ON "Deal"("eventId");
CREATE INDEX IF NOT EXISTS "Deal_workspaceId_stage_createdAt_idx" ON "Deal"("workspaceId", "stage", "createdAt");
CREATE INDEX IF NOT EXISTS "Deal_workspaceId_assignedToId_idx" ON "Deal"("workspaceId", "assignedToId");
CREATE INDEX IF NOT EXISTS "Deal_workspaceId_adId_idx" ON "Deal"("workspaceId", "adId");
CREATE INDEX IF NOT EXISTS "Deal_leadId_idx" ON "Deal"("leadId");
CREATE INDEX IF NOT EXISTS "DealStageHistory_dealId_createdAt_idx" ON "DealStageHistory"("dealId", "createdAt");
CREATE INDEX IF NOT EXISTS "DealStageHistory_workspaceId_createdAt_idx" ON "DealStageHistory"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "CrmTask_workspaceId_completed_dueAt_idx" ON "CrmTask"("workspaceId", "completed", "dueAt");
CREATE UNIQUE INDEX IF NOT EXISTS "CrmOutbox_idempotencyKey_key" ON "CrmOutbox"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "CrmOutbox_workspaceId_status_nextRetryAt_idx" ON "CrmOutbox"("workspaceId", "status", "nextRetryAt");

-- ForeignKeys
DO $$ BEGIN
  ALTER TABLE "Deal" ADD CONSTRAINT "Deal_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "Deal" ADD CONSTRAINT "Deal_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AgentConversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "DealStageHistory" ADD CONSTRAINT "DealStageHistory_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
