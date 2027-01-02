-- Stage 2 review: send retries, in-norm counts, per-day evaluation markers.

CREATE TYPE "AnalyticsSendStatus_new" AS ENUM ('PENDING', 'SENT', 'FAILED');

ALTER TABLE "AlertLog" ALTER COLUMN "status" TYPE "AnalyticsSendStatus_new"
  USING (
    CASE
      WHEN "status"::text = 'ERROR' THEN 'FAILED'::"AnalyticsSendStatus_new"
      ELSE "status"::text::"AnalyticsSendStatus_new"
    END
  );

ALTER TABLE "ReportLog" ALTER COLUMN "status" TYPE "AnalyticsSendStatus_new"
  USING (
    CASE
      WHEN "status"::text = 'ERROR' THEN 'FAILED'::"AnalyticsSendStatus_new"
      ELSE "status"::text::"AnalyticsSendStatus_new"
    END
  );

DROP TYPE "AnalyticsSendStatus";
ALTER TYPE "AnalyticsSendStatus_new" RENAME TO "AnalyticsSendStatus";

ALTER TABLE "DailyManagerStats" ADD COLUMN IF NOT EXISTS "inNormCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "AlertLog" ADD COLUMN IF NOT EXISTS "conversationId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AlertLog" ADD COLUMN IF NOT EXISTS "text" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AlertLog" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AlertLog" ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3);

ALTER TABLE "ReportLog" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ReportLog" ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "AlertLog_status_nextAttemptAt_idx" ON "AlertLog"("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "ReportLog_status_nextAttemptAt_idx" ON "ReportLog"("status", "nextAttemptAt");

CREATE TABLE IF NOT EXISTS "AnalyticsDayState" (
    "date" DATE NOT NULL,
    "recalcAt" TIMESTAMP(3),
    "evalSampled" BOOLEAN NOT NULL DEFAULT false,
    "evalSkippedBudget" BOOLEAN NOT NULL DEFAULT false,
    "evalIncomplete" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AnalyticsDayState_pkey" PRIMARY KEY ("date")
);
