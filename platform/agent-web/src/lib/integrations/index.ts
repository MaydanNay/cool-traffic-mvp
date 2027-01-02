/**
 * Единая точка входа слоя интеграций платформы maydi.
 *
 * Реэкспортирует центральный реестр и шину Outbox.
 * Конкретные коннекторы доступны по подпутям:
 *   @/lib/integrations/meta
 *   @/lib/integrations/crm
 *   @/lib/integrations/google
 *   @/lib/integrations/telegram
 *   @/lib/integrations/web
 */
export * from "@/lib/integrations/registry";
export * from "@/lib/integrations/outbox";
