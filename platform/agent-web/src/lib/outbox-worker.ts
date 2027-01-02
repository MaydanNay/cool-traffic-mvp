import { processCrmOutboxBatch, releaseStuckAdsEvents } from "@/lib/crm-integrations";

const INTERVAL_MS = 60_000;
const BATCH = 50;
const MAX_BATCHES = 20;

let started = false;

/** Раз в минуту отправляет очередь CRM, чтобы повтор не ждал следующего действия менеджера. */
export function startOutboxWorker(): void {
  if (started) return;
  started = true;

  const tick = async () => {
    try {
      await releaseStuckAdsEvents();
      // После сбоя событий может накопиться много: разбираем все сразу, а не по пачке в минуту
      for (let i = 0; i < MAX_BATCHES; i += 1) {
        const { processed } = await processCrmOutboxBatch({ limit: BATCH });
        if (processed < BATCH) break;
      }
    } catch (error) {
      console.error("[outbox-worker] не удалось обработать очередь", error);
    }
    // Следующий запуск только после завершения текущего, чтобы они не накладывались
    schedule();
  };
  const schedule = () => {
    setTimeout(() => void tick(), INTERVAL_MS).unref?.();
  };
  schedule();
}
