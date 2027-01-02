-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "SalesAuditStatus" AS ENUM ('queued', 'running', 'completed', 'failed');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "SalesAuditRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "requestedById" TEXT NOT NULL,
    "periodFrom" TIMESTAMP(3) NOT NULL,
    "periodTo" TIMESTAMP(3) NOT NULL,
    "managerId" TEXT,
    "status" "SalesAuditStatus" NOT NULL DEFAULT 'queued',
    "totalConversations" INTEGER NOT NULL DEFAULT 0,
    "avgFirstResponseSec" INTEGER,
    "lostOpportunitiesCount" INTEGER NOT NULL DEFAULT 0,
    "overallScore" INTEGER NOT NULL DEFAULT 0,
    "summaryText" TEXT,
    "topIssuesJson" JSONB,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "SalesAuditRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SalesAuditItem" (
    "id" TEXT NOT NULL,
    "auditRunId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "conversationId" TEXT NOT NULL,
    "dealId" TEXT,
    "score" INTEGER NOT NULL DEFAULT 0,
    "firstResponseSec" INTEGER,
    "isLostOpportunity" BOOLEAN NOT NULL DEFAULT false,
    "missedObjections" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "stageMismatch" TEXT,
    "summary" TEXT NOT NULL,
    "recommendations" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SalesAuditItem_pkey" PRIMARY KEY ("id")
);

-- Indexes
CREATE INDEX IF NOT EXISTS "SalesAuditRun_workspaceId_createdAt_idx" ON "SalesAuditRun"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "SalesAuditItem_auditRunId_idx" ON "SalesAuditItem"("auditRunId");
CREATE INDEX IF NOT EXISTS "SalesAuditItem_workspaceId_createdAt_idx" ON "SalesAuditItem"("workspaceId", "createdAt");

-- ForeignKey
DO $$ BEGIN
  ALTER TABLE "SalesAuditItem" ADD CONSTRAINT "SalesAuditItem_auditRunId_fkey" FOREIGN KEY ("auditRunId") REFERENCES "SalesAuditRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
