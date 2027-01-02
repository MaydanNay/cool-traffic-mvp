-- Эти колонки есть в schema.prisma, но не попали ни в одну миграцию:
-- без "Lead"."notes" не открывается карточка сделки. Если они уже есть, ничего не меняется.
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "notes" TEXT;
ALTER TABLE "AgentSettings" ADD COLUMN IF NOT EXISTS "instagramDirectEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "AgentSettings" ADD COLUMN IF NOT EXISTS "instagramCommentsEnabled" BOOLEAN NOT NULL DEFAULT false;
