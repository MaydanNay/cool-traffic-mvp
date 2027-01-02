-- Идемпотентная миграция для MVP AI-аудита звонков (внутри модуля sales_ai_audit).
CREATE TABLE IF NOT EXISTS "SalesCallAudit" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "uploadedById" TEXT NOT NULL,
    "managerId" TEXT,
    "managerName" TEXT,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "externalCallId" TEXT,
    "dealId" TEXT,
    "clientLabel" TEXT,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    "durationSec" INTEGER,
    "checklistPreset" TEXT NOT NULL DEFAULT 'standard',
    "status" TEXT NOT NULL DEFAULT 'completed',
    "transcriptText" TEXT NOT NULL,
    "dialogueJson" JSONB,
    "score" INTEGER NOT NULL DEFAULT 0,
    "isLostOpportunity" BOOLEAN NOT NULL DEFAULT false,
    "estimatedLossKzt" INTEGER,
    "checklistJson" JSONB,
    "mistakesJson" JSONB,
    "missedObjections" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "summary" TEXT NOT NULL,
    "recommendations" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesCallAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SalesCallAudit_workspaceId_createdAt_idx"
    ON "SalesCallAudit"("workspaceId", "createdAt");

CREATE INDEX IF NOT EXISTS "SalesCallAudit_workspaceId_managerId_createdAt_idx"
    ON "SalesCallAudit"("workspaceId", "managerId", "createdAt");
