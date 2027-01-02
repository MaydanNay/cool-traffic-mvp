-- AmoRawEvent: uniqueness by canonical payload hash, not entity id.
ALTER TABLE "AmoRawEvent" ADD COLUMN IF NOT EXISTS "dedupKey" TEXT;

UPDATE "AmoRawEvent"
SET "dedupKey" = md5("payload"::text) || md5("id")
WHERE "dedupKey" IS NULL;

ALTER TABLE "AmoRawEvent" ALTER COLUMN "dedupKey" SET NOT NULL;

DROP INDEX IF EXISTS "AmoRawEvent_source_eventType_externalId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "AmoRawEvent_source_dedupKey_key" ON "AmoRawEvent"("source", "dedupKey");
CREATE INDEX IF NOT EXISTS "AmoRawEvent_externalId_idx" ON "AmoRawEvent"("externalId");

-- talk_id is an attribute, not the dialog identity.
DROP INDEX IF EXISTS "AgentConversation_amoTalkId_key";
CREATE INDEX IF NOT EXISTS "AgentConversation_amoTalkId_idx" ON "AgentConversation"("amoTalkId");
CREATE INDEX IF NOT EXISTS "AgentConversation_amoContactId_idx" ON "AgentConversation"("amoContactId");

ALTER TABLE "AgentConversation" ADD COLUMN IF NOT EXISTS "lastMessageDirection" TEXT;
ALTER TABLE "AgentConversation" ADD COLUMN IF NOT EXISTS "lastClientMessageAt" TIMESTAMP(3);
ALTER TABLE "AgentConversation" ADD COLUMN IF NOT EXISTS "amoStateAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "AgentConversation_lastMessageDirection_lastClientMessageAt_idx"
  ON "AgentConversation"("lastMessageDirection", "lastClientMessageAt");

-- One amoCRM dialog per lead; contact-only dialogs unique while lead is unknown.
CREATE UNIQUE INDEX IF NOT EXISTS "AgentConversation_amocrm_amoLeadId_key"
  ON "AgentConversation"("amoLeadId")
  WHERE "channel" = 'amocrm' AND "amoLeadId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "AgentConversation_amocrm_contact_only_key"
  ON "AgentConversation"("amoContactId")
  WHERE "channel" = 'amocrm' AND "amoLeadId" IS NULL AND "amoContactId" IS NOT NULL;

ALTER TABLE "AmoLead" ADD COLUMN IF NOT EXISTS "amoUpdatedAt" TIMESTAMP(3);

-- Backfill waiting fields from the latest stored message.
WITH last_msg AS (
  SELECT DISTINCT ON ("conversationId")
    "conversationId",
    "role",
    "authorType",
    COALESCE("sentAt", "createdAt") AS at
  FROM "AgentMessage"
  ORDER BY "conversationId", COALESCE("sentAt", "createdAt") DESC, "id" DESC
),
last_client AS (
  SELECT
    "conversationId",
    MAX(COALESCE("sentAt", "createdAt")) AS at
  FROM "AgentMessage"
  WHERE "authorType" = 'CLIENT' OR ("authorType" IS NULL AND "role" = 'user')
  GROUP BY "conversationId"
)
UPDATE "AgentConversation" c
SET
  "lastMessageDirection" = CASE
    WHEN lm."authorType" IS NOT NULL THEN lm."authorType"::text
    WHEN lm."role" = 'user' THEN 'CLIENT'
    WHEN lm."role" = 'operator' THEN 'OPERATOR'
    WHEN lm."role" = 'assistant' THEN 'BOT'
    ELSE c."lastMessageDirection"
  END,
  "lastClientMessageAt" = lc.at
FROM last_msg lm
LEFT JOIN last_client lc ON lc."conversationId" = lm."conversationId"
WHERE c.id = lm."conversationId";
