import {
  processQueuedCallAudits,
  processScheduledCallDigests,
} from "@/lib/sales-call-webhook-service";

const INTERVAL_MS = 30_000;

let started = false;

/** Раз в 30 секунд обрабатывает очередь входящих звонков и проверяет расписание дневной сводки в Telegram. */
export function startCallAuditWorker(): void {
  if (started) return;
  started = true;

  const tick = async () => {
    try {
      await processQueuedCallAudits({ limit: 5 });
    } catch (error) {
      console.error("[call-audit-worker] ошибка обработки очереди звонков", {
        message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
      });
    }

    try {
      await processScheduledCallDigests();
    } catch (error) {
      console.error("[call-audit-worker] ошибка проверки расписания сводок", {
        message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
      });
    }

    // Планируем следующий проход только после завершения текущего, чтобы тики не накладывались.
    schedule();
  };

  const schedule = () => {
    setTimeout(() => void tick(), INTERVAL_MS).unref?.();
  };

  schedule();
}
