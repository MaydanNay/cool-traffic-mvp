-- AlterTable
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "channel" "AgentChannel";
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "platformUserId" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "username" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Lead_channel_platformUserId_idx" ON "Lead"("channel", "platformUserId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Lead_phone_idx" ON "Lead"("phone");

-- One open lead per channel + platform user (mirrors telegramUserId open uidx).
CREATE UNIQUE INDEX IF NOT EXISTS "Lead_channel_platform_open_uidx"
ON "Lead" ("channel", "platformUserId")
WHERE "channel" IS NOT NULL
  AND "platformUserId" IS NOT NULL
  AND "status" IN ('NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED');
