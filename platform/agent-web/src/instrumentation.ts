export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Load webhook routes so their flush handlers are registered before recovery.
  await Promise.all([
    import("@/app/api/webhooks/instagram/route"),
    import("@/app/api/webhooks/whatsapp/route"),
    import("@/app/api/webhooks/threads/route"),
    import("@/app/api/webhooks/wazzup/route"),
  ]);

  const { restoreInboundQueue } = await import("@/lib/inbound-debounce");
  const { recoverInboundDeliveries } = await import("@/lib/inbound-delivery");
  const { pruneDoneDedup } = await import("@/lib/inbound-store");

  try {
    pruneDoneDedup();
    restoreInboundQueue();
  } catch (error) {
    console.error("[instrumentation] inbound queue recovery failed", error);
  }

  // The HTTP server starts listening after register() returns.
  setTimeout(() => {
    void recoverInboundDeliveries().catch((error) => {
      console.error("[instrumentation] inbound delivery recovery failed", error);
    });
  }, 5_000).unref?.();

  // Только на сервере: локальный запуск с рабочей базой не должен отправлять события клиентов.
  if (process.env.NODE_ENV === "production") {
    const [{ startOutboxWorker }, { startCallAuditWorker }] = await Promise.all([
      import("@/lib/outbox-worker"),
      import("@/lib/call-audit-worker"),
    ]);
    startOutboxWorker();
    startCallAuditWorker();
  }
}
