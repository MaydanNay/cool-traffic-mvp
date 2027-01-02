/**
 * Метка клика из рекламы WhatsApp (ctwa_clid). С ней продажа уходит в Meta как событие переписки,
 * поэтому случайный текст из поля CRM («нет», ссылка, телефон) не принимаем: Meta отклонила бы всю продажу.
 */
export function parseCtwaClid(raw: unknown): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const clid = typeof value === "string" ? value.trim() : "";
  return /^(?=.*[A-Za-z])[\w-]{10,1000}$/.test(clid) ? clid : undefined;
}
