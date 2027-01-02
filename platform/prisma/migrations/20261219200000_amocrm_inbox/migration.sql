-- AlterEnum
ALTER TYPE "AgentChannel" ADD VALUE IF NOT EXISTS 'amocrm';

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "AgentMessageAuthorType" AS ENUM ('CLIENT', 'MANAGER', 'BOT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "AmoRawEventSource" AS ENUM ('WEBHOOK', 'API_EVENTS', 'BOOTSTRAP');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- AlterTable
ALTER TABLE "AgentConversation" ADD COLUMN IF NOT EXISTS "readOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AgentConversation" ADD COLUMN IF NOT EXISTS "amoTalkId" INTEGER;
ALTER TABLE "AgentConversation" ADD COLUMN IF NOT EXISTS "amoLeadId" INTEGER;
ALTER TABLE "AgentConversation" ADD COLUMN IF NOT EXISTS "amoContactId" INTEGER;

ALTER TABLE "AgentMessage" ADD COLUMN IF NOT EXISTS "authorType" "AgentMessageAuthorType";
ALTER TABLE "AgentMessage" ADD COLUMN IF NOT EXISTS "amoMessageId" TEXT;
ALTER TABLE "AgentMessage" ADD COLUMN IF NOT EXISTS "amoAuthorId" INTEGER;
ALTER TABLE "AgentMessage" ADD COLUMN IF NOT EXISTS "amoAuthorName" TEXT;
ALTER TABLE "AgentMessage" ADD COLUMN IF NOT EXISTS "amoLeadResponsibleId" INTEGER;
ALTER TABLE "AgentMessage" ADD COLUMN IF NOT EXISTS "sentAt" TIMESTAMP(3);
ALTER TABLE "AgentMessage" ADD COLUMN IF NOT EXISTS "textAvailable" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE IF NOT EXISTS "AmoRawEvent" (
    "id" TEXT NOT NULL,
    "source" "AmoRawEventSource" NOT NULL,
    "eventType" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "AmoRawEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AmoUser" (
    "id" TEXT NOT NULL,
    "amoUserId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isExcluded" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AmoUser_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AmoLead" (
    "id" TEXT NOT NULL,
    "amoLeadId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "pipelineId" INTEGER,
    "statusId" INTEGER,
    "responsibleUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "AmoLead_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AmoPipeline" (
    "id" TEXT NOT NULL,
    "amoPipelineId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "statuses" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AmoPipeline_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AmoSyncState" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AmoSyncState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AgentConversation_amoTalkId_key" ON "AgentConversation"("amoTalkId");
CREATE INDEX IF NOT EXISTS "AgentConversation_channel_lastMessageAt_idx" ON "AgentConversation"("channel", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "AgentConversation_amoLeadId_idx" ON "AgentConversation"("amoLeadId");
CREATE INDEX IF NOT EXISTS "AgentConversation_readOnly_idx" ON "AgentConversation"("readOnly");

CREATE UNIQUE INDEX IF NOT EXISTS "AgentMessage_amoMessageId_key" ON "AgentMessage"("amoMessageId");
CREATE INDEX IF NOT EXISTS "AgentMessage_conversationId_sentAt_idx" ON "AgentMessage"("conversationId", "sentAt");

CREATE UNIQUE INDEX IF NOT EXISTS "AmoRawEvent_source_eventType_externalId_key" ON "AmoRawEvent"("source", "eventType", "externalId");
CREATE INDEX IF NOT EXISTS "AmoRawEvent_receivedAt_idx" ON "AmoRawEvent"("receivedAt");
CREATE INDEX IF NOT EXISTS "AmoRawEvent_processedAt_idx" ON "AmoRawEvent"("processedAt");

CREATE UNIQUE INDEX IF NOT EXISTS "AmoUser_amoUserId_key" ON "AmoUser"("amoUserId");
CREATE UNIQUE INDEX IF NOT EXISTS "AmoLead_amoLeadId_key" ON "AmoLead"("amoLeadId");
CREATE INDEX IF NOT EXISTS "AmoLead_responsibleUserId_idx" ON "AmoLead"("responsibleUserId");
CREATE UNIQUE INDEX IF NOT EXISTS "AmoPipeline_amoPipelineId_key" ON "AmoPipeline"("amoPipelineId");
CREATE UNIQUE INDEX IF NOT EXISTS "AmoSyncState_key_key" ON "AmoSyncState"("key");
