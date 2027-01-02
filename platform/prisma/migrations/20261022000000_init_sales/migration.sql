-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "KnowledgeDocumentStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "AgentChannel" AS ENUM ('telegram', 'instagram', 'whatsapp', 'wazzup', 'threads', 'test');

-- CreateEnum
CREATE TYPE "AgentConversationMode" AS ENUM ('AGENT', 'HUMAN');

-- CreateTable
CREATE TABLE "Lead" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "source" TEXT,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "telegramUserId" TEXT,
    "quizAnswers" JSONB,
    "quizFit" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "salesEnabled" BOOLEAN NOT NULL DEFAULT true,
    "instagramEnabled" BOOLEAN NOT NULL DEFAULT false,
    "whatsappEnabled" BOOLEAN NOT NULL DEFAULT false,
    "wazzupEnabled" BOOLEAN NOT NULL DEFAULT false,
    "threadsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "instagramCreds" JSONB,
    "whatsappCreds" JSONB,
    "telegramCreds" JSONB,
    "threadsCreds" JSONB,
    "llmModel" TEXT NOT NULL DEFAULT 'gpt-6-luna',
    "promptBase" TEXT,
    "knowledgeBase" TEXT NOT NULL,
    "extraInstructions" TEXT,
    "welcomeMessage" TEXT,
    "managerName" TEXT,
    "inboundIdleMs" INTEGER NOT NULL DEFAULT 12000,
    "inboundMaxWaitMs" INTEGER NOT NULL DEFAULT 30000,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentKeyword" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "keyword" TEXT NOT NULL,
    "matchMode" TEXT NOT NULL DEFAULT 'contains',
    "message" TEXT,
    "link" TEXT,
    "fileName" TEXT,
    "fileMimeType" TEXT,
    "fileData" BYTEA,
    "fileSize" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentKeyword_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeDocument" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "textExtract" TEXT,
    "status" "KnowledgeDocumentStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "data" BYTEA,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentConversation" (
    "id" TEXT NOT NULL,
    "channel" "AgentChannel" NOT NULL,
    "externalUserId" TEXT NOT NULL,
    "platformUserId" TEXT,
    "platformMeta" JSONB,
    "displayName" TEXT,
    "preview" TEXT,
    "mode" "AgentConversationMode" NOT NULL DEFAULT 'AGENT',
    "humanUntil" TIMESTAMP(3),
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Lead_telegramUserId_idx" ON "Lead"("telegramUserId");

-- CreateIndex
CREATE INDEX "AgentKeyword_enabled_sortOrder_idx" ON "AgentKeyword"("enabled", "sortOrder");

-- CreateIndex
CREATE INDEX "KnowledgeDocument_status_createdAt_idx" ON "KnowledgeDocument"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AgentConversation_lastMessageAt_idx" ON "AgentConversation"("lastMessageAt");

-- CreateIndex
CREATE INDEX "AgentConversation_mode_humanUntil_idx" ON "AgentConversation"("mode", "humanUntil");

-- CreateIndex
CREATE UNIQUE INDEX "AgentConversation_channel_externalUserId_key" ON "AgentConversation"("channel", "externalUserId");

-- CreateIndex
CREATE INDEX "AgentMessage_conversationId_createdAt_idx" ON "AgentMessage"("conversationId", "createdAt");

-- AddForeignKey
ALTER TABLE "AgentMessage" ADD CONSTRAINT "AgentMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AgentConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Partial unique: one open lead per telegram user (matches ai_school prod).
CREATE UNIQUE INDEX IF NOT EXISTS "Lead_telegramUserId_open_uidx"
ON "Lead" ("telegramUserId")
WHERE "telegramUserId" IS NOT NULL
  AND "status" IN ('NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED');
