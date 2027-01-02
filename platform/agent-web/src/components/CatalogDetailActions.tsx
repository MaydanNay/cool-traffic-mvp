"use client";

import { useState } from "react";
import CatalogLeadForm from "@/components/CatalogLeadForm";
import type { ServiceCatalogItem } from "@/lib/service-catalog";

export default function CatalogDetailActions({ item }: { item: ServiceCatalogItem }) {
  const [copied, setCopied] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const handleCopy = async () => {
    const reqs = item.clientRequirements.map((r) => `• ${r}`).join("\n");
    const text = [
      `${item.title} (срок запуска: ${item.setupTime})`,
      "",
      item.summary,
      "",
      `Результат: ${item.expectedOutcome}`,
      "",
      "Что нужно для старта:",
      reqs,
    ].join("\n");
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };

  return (
    <div className="mcat-aside__actions">
      <button type="button" onClick={() => setModalOpen(true)} className="mcat-btn mcat-btn--primary">
        Запросить подключение
      </button>
      <button type="button" onClick={handleCopy} className="mcat-btn mcat-btn--quiet">
        {copied ? "Чек-лист скопирован" : "Скопировать чек-лист"}
      </button>

      {modalOpen && (
        <CatalogLeadForm variant="modal" selectedItems={[item]} onClose={() => setModalOpen(false)} />
      )}
    </div>
  );
}
