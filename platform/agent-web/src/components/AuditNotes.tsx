import { X } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";

/** Сообщения раздела: остаются на виду при прокрутке, закрываются крестиком. */
export default function AuditNotes({
  error,
  notice,
  onClose,
}: {
  error: string | null;
  notice?: string | null;
  onClose: () => void;
}) {
  if (!error && !notice) return null;
  return (
    <div className="maudit-notes">
      {notice && <AdsNote tone="ok">{notice}</AdsNote>}
      {error && <AdsNote tone="error">{error}</AdsNote>}
      <button type="button" onClick={onClose} aria-label="Закрыть сообщение">
        <X size={17} aria-hidden="true" />
      </button>
    </div>
  );
}
