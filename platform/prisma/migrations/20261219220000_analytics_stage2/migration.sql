-- Stage 2 analytics tables. Existing models are unchanged.

CREATE TYPE "ResponseEventStatus" AS ENUM ('ANSWERED', 'OPEN');
CREATE TYPE "ReportRecipientRole" AS ENUM ('OWNER', 'ROP');
CREATE TYPE "AlertLevel" AS ENUM ('FIRST', 'ESCALATION');
CREATE TYPE "AnalyticsSendStatus" AS ENUM ('PENDING', 'SENT', 'ERROR');
CREATE TYPE "DialogEvaluationStatus" AS ENUM ('OK', 'ERROR', 'SKIPPED');

CREATE TABLE "AnalyticsSettings" (
    "id" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Almaty',
    "workHours" JSONB NOT NULL,
    "holidays" JSONB NOT NULL,
    "alertNewMin" INTEGER NOT NULL DEFAULT 10,
    "alertOtherMin" INTEGER NOT NULL DEFAULT 30,
    "alertEscalationMin" INTEGER NOT NULL DEFAULT 120,
    "normFirstMin" INTEGER NOT NULL DEFAULT 10,
    "normOtherMin" INTEGER NOT NULL DEFAULT 30,
    "reportTime" TEXT NOT NULL DEFAULT '09:00',
    "evalModel" TEXT NOT NULL DEFAULT 'gpt-6-luna',
    "dailyLlmBudgetUsd" DOUBLE PRECISION NOT NULL DEFAULT 3,
    "showClientSnippet" BOOLEAN NOT NULL DEFAULT true,
    "sourceChannel" TEXT NOT NULL DEFAULT 'amocrm',
    "lastRecalcAt" TIMESTAMP(3),
    "lastEvalAt" TIMESTAMP(3),
    "lastReportAt" TIMESTAMP(3),
    "lastEvalStatus" TEXT,
    "lastReportStatus" TEXT,
    "evalSampled" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnalyticsSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReportRecipient" (
    "id" TEXT NOT NULL,
    "telegramChatId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "ReportRecipientRole" NOT NULL,
    "alertsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "reportEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReportRecipient_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReportRecipient_telegramChatId_key" ON "ReportRecipient"("telegramChatId");

CREATE TABLE "ResponseEvent" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "clientMessageId" TEXT NOT NULL,
    "replyMessageId" TEXT,
    "amoUserId" INTEGER,
    "isFirstInConversation" BOOLEAN NOT NULL DEFAULT false,
    "clientAt" TIMESTAMP(3) NOT NULL,
    "replyAt" TIMESTAMP(3),
    "responseSecRaw" INTEGER,
    "responseSecWork" INTEGER,
    "status" "ResponseEventStatus" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ResponseEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ResponseEvent_clientMessageId_key" ON "ResponseEvent"("clientMessageId");
CREATE INDEX "ResponseEvent_status_clientAt_idx" ON "ResponseEvent"("status", "clientAt");
CREATE INDEX "ResponseEvent_conversationId_clientAt_idx" ON "ResponseEvent"("conversationId", "clientAt");
CREATE INDEX "ResponseEvent_amoUserId_clientAt_idx" ON "ResponseEvent"("amoUserId", "clientAt");

CREATE TABLE "DailyManagerStats" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amoUserId" INTEGER,
    "newInquiries" INTEGER NOT NULL DEFAULT 0,
    "waitsOpened" INTEGER NOT NULL DEFAULT 0,
    "answered" INTEGER NOT NULL DEFAULT 0,
    "unanswered" INTEGER NOT NULL DEFAULT 0,
    "unansweredInNew" INTEGER NOT NULL DEFAULT 0,
    "firstResponseMedianMin" DOUBLE PRECISION,
    "firstResponseAvgMin" DOUBLE PRECISION,
    "responseMedianMin" DOUBLE PRECISION,
    "responseAvgMin" DOUBLE PRECISION,
    "responseP90Min" DOUBLE PRECISION,
    "inNormShare" DOUBLE PRECISION,
    "firstInNormShare" DOUBLE PRECISION,
    "longestWaitSec" INTEGER,
    "longestWaitLeadId" INTEGER,
    "longestWaitConversationId" TEXT,
    "avgQualityScore" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DailyManagerStats_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DailyManagerStats_date_idx" ON "DailyManagerStats"("date");
-- Postgres UNIQUE treats NULLs as distinct; department row uses COALESCE.
CREATE UNIQUE INDEX "DailyManagerStats_date_amoUserId_key" ON "DailyManagerStats"("date", (COALESCE("amoUserId", -1)));

CREATE TABLE "DialogEvaluation" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amoUserId" INTEGER,
    "scores" JSONB NOT NULL,
    "totalScore" INTEGER NOT NULL,
    "flags" TEXT[],
    "summary" TEXT NOT NULL,
    "worstQuote" TEXT,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" "DialogEvaluationStatus" NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DialogEvaluation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DialogEvaluation_conversationId_date_key" ON "DialogEvaluation"("conversationId", "date");
CREATE INDEX "DialogEvaluation_date_totalScore_idx" ON "DialogEvaluation"("date", "totalScore");

CREATE TABLE "AlertLog" (
    "id" TEXT NOT NULL,
    "clientMessageId" TEXT NOT NULL,
    "level" "AlertLevel" NOT NULL,
    "recipientId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "status" "AnalyticsSendStatus" NOT NULL,
    "error" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AlertLog_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AlertLog_clientMessageId_level_recipientId_key" ON "AlertLog"("clientMessageId", "level", "recipientId");
CREATE INDEX "AlertLog_status_createdAt_idx" ON "AlertLog"("status", "createdAt");

CREATE TABLE "ReportLog" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "recipientId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "status" "AnalyticsSendStatus" NOT NULL,
    "error" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReportLog_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReportLog_date_recipientId_key" ON "ReportLog"("date", "recipientId");
