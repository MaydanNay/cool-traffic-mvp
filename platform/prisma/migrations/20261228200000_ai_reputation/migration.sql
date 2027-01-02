-- Идемпотентная миграция для модуля AI-репутация и перехват негатива (ai_reputation).
CREATE TABLE IF NOT EXISTS "ReputationRequest" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "token" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "externalOrderId" TEXT,
    "dealId" TEXT,
    "clientName" TEXT,
    "clientPhoneMasked" TEXT,
    "branchName" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'link',
    "deliveryStatus" TEXT NOT NULL DEFAULT 'ready',
    "deliveryError" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "rating" INTEGER,
    "feedbackText" TEXT,
    "issueCategory" TEXT,
    "aiDraftReply" TEXT,
    "redirectedTo" TEXT,
    "resolutionNote" TEXT,
    "ratedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReputationRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ReputationRequest_token_key"
    ON "ReputationRequest"("token");

CREATE INDEX IF NOT EXISTS "ReputationRequest_workspaceId_createdAt_idx"
    ON "ReputationRequest"("workspaceId", "createdAt");

CREATE INDEX IF NOT EXISTS "ReputationRequest_workspaceId_status_createdAt_idx"
    ON "ReputationRequest"("workspaceId", "status", "createdAt");

CREATE INDEX IF NOT EXISTS "ReputationRequest_workspaceId_source_externalOrderId_idx"
    ON "ReputationRequest"("workspaceId", "source", "externalOrderId");
