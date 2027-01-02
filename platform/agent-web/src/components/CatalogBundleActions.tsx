"use client";

import Link from "next/link";
import { useState } from "react";
import CatalogLeadForm from "@/components/CatalogLeadForm";
import { catalogCopy } from "@/lib/catalog-copy";
import type { CatalogBundle } from "@/lib/catalog-bundles";
import type { ServiceCatalogItem } from "@/lib/service-catalog";

export default function CatalogBundleActions({
  bundle,
  services,
}: {
  bundle: CatalogBundle;
  services: ServiceCatalogItem[];
}) {
  const [copied, setCopied] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const pickHref = `/catalog?pick=${encodeURIComponent(services.map((s) => s.id).join(","))}#solutions`;

  const handleCopy = async () => {
    const serviceLines = services.map((s, idx) => `${idx + 1}. ${catalogCopy(s).title}`).join("\n");
    const reqs = bundle.requirements.map((r) => `• ${r}`).join("\n");
    const text = [
      `${bundle.title} (срок запуска: ${bundle.setupTime})`,
      "",
      bundle.description,
      "",
      "Подключённые сервисы:",
      serviceLines,
      "",
      `Результат: ${bundle.outcome}`,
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
        Запросить запуск
      </button>
      <Link href={pickHref} className="mcat-btn mcat-btn--quiet">
        Изменить состав в конструкторе
      </Link>
      <button type="button" onClick={handleCopy} className="mcat-btn mcat-btn--quiet">
        {copied ? "Чек-лист скопирован" : "Скопировать чек-лист"}
      </button>

      {modalOpen && (
        <CatalogLeadForm
          variant="modal"
          initialPackage={bundle.title}
          selectedItems={services}
          onClose={() => setModalOpen(false)}
        />
      )}
    </div>
  );
}
