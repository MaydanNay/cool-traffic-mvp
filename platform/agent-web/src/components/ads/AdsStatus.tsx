import { Check, CircleAlert, CircleDashed, LoaderCircle, Minus, Pause, type LucideIcon } from "lucide-react";

const STATUSES: Record<string, { label: string; Icon: LucideIcon; className?: string; spin?: boolean }> = {
  ok: { label: "Готово", Icon: Check },
  partial: { label: "Частично", Icon: CircleDashed },
  error: { label: "Ошибка", Icon: CircleAlert, className: "mads-status--error" },
  running: { label: "Идёт", Icon: LoaderCircle, spin: true },
  sent: { label: "Отправлено", Icon: Check },
  interrupted: { label: "Прерван", Icon: CircleAlert, className: "mads-status--error" },
  mock: { label: "Тест, не отправлено", Icon: Minus, className: "mads-status--off" },
  dry_run: { label: "Тест, не отправлено", Icon: Minus, className: "mads-status--off" },
  duplicate: { label: "Уже создан", Icon: Minus, className: "mads-status--off" },
  nothing_to_send: { label: "Нечего отправлять", Icon: Minus, className: "mads-status--off" },
  failed: { label: "Не доставлено", Icon: CircleAlert, className: "mads-status--error" },
  enabled: { label: "Активен", Icon: Check },
  // Статусы Meta (effective_status)
  ACTIVE: { label: "Активно", Icon: Check },
  PAUSED: { label: "На паузе", Icon: Pause, className: "mads-status--off" },
  CAMPAIGN_PAUSED: { label: "Кампания на паузе", Icon: Pause, className: "mads-status--off" },
  ADSET_PAUSED: { label: "Группа на паузе", Icon: Pause, className: "mads-status--off" },
  PENDING_REVIEW: { label: "На проверке", Icon: CircleDashed },
  IN_PROCESS: { label: "Обрабатывается", Icon: CircleDashed },
  PREAPPROVED: { label: "Одобрено", Icon: Check },
  DISAPPROVED: { label: "Отклонено", Icon: CircleAlert, className: "mads-status--error" },
  WITH_ISSUES: { label: "Есть проблемы", Icon: CircleAlert, className: "mads-status--error" },
  PENDING_BILLING_INFO: { label: "Нет оплаты", Icon: CircleAlert, className: "mads-status--error" },
  ARCHIVED: { label: "В архиве", Icon: Minus, className: "mads-status--off" },
  DELETED: { label: "Удалено", Icon: Minus, className: "mads-status--off" },
  disabled: { label: "Выключен", Icon: Minus, className: "mads-status--off" },
};

/** Статус словом и иконкой, а не только цветом. Незнакомый статус сервиса выводится как есть. */
export default function AdsStatus({ status }: { status: string }) {
  const known = STATUSES[status];
  if (!known) return <span className="mads-status">{status}</span>;
  const { label, Icon, className = "", spin } = known;
  return (
    <span className={`mads-status ${className}`}>
      <Icon size={15} aria-hidden="true" className={spin ? "mads-spin" : undefined} />
      {label}
    </span>
  );
}
