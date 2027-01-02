"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import type { DuplicatePair, Party } from "@/lib/duplicates";

type Result = { checked: number; pairs: DuplicatePair[]; truncated: boolean };

const REASONS = { bin: "один БИН/ИИН", phone: "один телефон", name: "похожее название" } as const;

function Cell({ party }: { party: Party }) {
  return (
    <>
      {party.name}
      <div className="maudit-hint">
        {[party.origin === "crm" ? "CRM" : `файл, строка ${party.id.slice(5)}`, party.phone, party.bin].filter(Boolean).join(" · ")}
      </div>
    </>
  );
}

export default function DuplicatesPanel({ workspaceId }: { workspaceId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const [source, setSource] = useState<"crm" | "file">("crm");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (file?: File) => {
      setBusy(true);
      setError("");
      setSource(file ? "file" : "crm");
      try {
        const body = file ? new FormData() : undefined;
        if (file) body!.append("file", file);
        const res = await fetch(`/api/crm/duplicates?workspaceId=${encodeURIComponent(workspaceId)}`, {
          method: file ? "POST" : "GET",
          body,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Не удалось проверить дубли");
        setResult(data as Result);
      } catch (e) {
        setResult(null);
        setError(e instanceof Error ? e.message : "Не удалось проверить дубли");
      } finally {
        setBusy(false);
      }
    },
    [workspaceId]
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="mteam-card maudit-stack">
      <div className="mteam-head">
        <div>
          <h2>Возможные дубли</h2>
          <p className="mteam-sub">
            Только подсказки: ничего не объединяется и не удаляется. Чтобы сравнить с 1С, сохраните список контрагентов
            в CSV со столбцами «Наименование», «БИН/ИИН», «Телефон».
          </p>
        </div>
        <div className="maudit-line">
          {source === "file" && (
            <button type="button" className="mcat-btn mcat-btn--quiet" disabled={busy} onClick={() => void load()}>
              Дубли в CRM
            </button>
          )}
          <button type="button" className="mcat-btn mcat-btn--quiet" disabled={busy} onClick={() => fileRef.current?.click()}>
            <Upload size={16} aria-hidden="true" />
            Сравнить файл из 1С
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          hidden
          aria-label="Файл CSV из 1С"
          accept=".csv,text/csv"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void load(file);
          }}
        />
      </div>

      {busy && <p className="maudit-hint">Проверяем…</p>}
      {error && <p className="maudit-hint is-warn" role="alert">{error}</p>}
      {!busy && result && (
        <>
          <p className="maudit-hint">
            {source === "file" ? "Строк из файла" : "Заявок в CRM"}: {result.checked}. Пар для проверки: {result.pairs.length}.
            {result.truncated && " Показаны не все: часть совпадений слишком частая или список длинный."}
          </p>
          {result.pairs.length > 0 && (
            <div className="mteam-table">
              <table>
                <thead>
                  <tr>
                    <th>Запись</th>
                    <th>Похожа на</th>
                    <th>Почему</th>
                  </tr>
                </thead>
                <tbody>
                  {result.pairs.map((p) => (
                    <tr key={`${p.a.id}|${p.b.id}`}>
                      <th><Cell party={p.a} /></th>
                      <td style={{ textAlign: "left", whiteSpace: "normal" }}><Cell party={p.b} /></td>
                      <td>{p.reasons.map((r) => REASONS[r]).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
