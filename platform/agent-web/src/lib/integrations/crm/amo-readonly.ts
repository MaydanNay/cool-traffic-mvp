export function isAmoReadonlyConversation(row: {
  channel?: string | null;
  readOnly?: boolean | null;
} | null): boolean {
  if (!row) return false;
  return row.readOnly === true || row.channel === "amocrm";
}

export const AMO_READONLY_ERROR =
  "Диалог из amoCRM — только просмотр. Отвечайте клиенту в amoCRM";
