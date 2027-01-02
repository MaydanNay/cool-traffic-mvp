-- Суммы сделок всегда вводили в тенге, а «RUB» ставился по умолчанию.
-- Меняем только подпись валюты, сами суммы не пересчитываем.
ALTER TABLE "Deal" ALTER COLUMN "currency" SET DEFAULT 'KZT';
UPDATE "Deal" SET "currency" = 'KZT' WHERE "currency" = 'RUB';

-- Неотправленные конверсии, чтобы в аналитику и Meta они ушли уже в тенге
UPDATE "CrmOutbox"
SET "payload" = jsonb_set("payload", '{currency}', '"KZT"')
WHERE "status" <> 'sent' AND "payload"->>'currency' = 'RUB';
