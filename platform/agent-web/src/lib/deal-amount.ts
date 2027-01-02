const MAX_AMOUNT = 10_000_000_000;

/**
 * Сумма, как её пишет менеджер: «150 000», «150.000 ₸», «1500,50».
 * null, если это не положительное число: сумма продажи должна быть больше нуля.
 */
export function parseDealAmount(raw: string): number | null {
  let text = raw.replace(/[\s\u00a0\u202f₸]/g, "");
  if (/^\d{1,3}([.,]\d{3})+$/.test(text)) text = text.replace(/[.,]/g, "");
  text = text.replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const amount = Number(text);
  return amount > 0 && amount <= MAX_AMOUNT ? amount : null;
}

/** Допустимо ли значение amount в запросе к API: ноль разрешён, сделка может быть ещё без суммы. */
export function isValidDealAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_AMOUNT;
}
