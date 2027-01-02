"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Play } from "lucide-react";
import { periodBounds, periodDates } from "@/lib/ads-report";
import AuditNotes from "@/components/AuditNotes";
import SalesCallsAuditTab from "@/components/SalesCallsAuditTab";
import StyledDropdown from "@/components/StyledDropdown";

type AuditRunRow = {
  id: string;
  status: string;
  totalConversations: number;
  avgFirstResponseSec: number | null;
  lostOpportunitiesCount: number;
  overallScore: number;
  summaryText: string | null;
  topIssuesJson: Array<{ issue: string; count: number }> | null;
  createdAt: string;
};

type AuditItemRow = {
  id: string;
  conversationId: string;
  dealId: string | null;
  score: number;
  firstResponseSec: number | null;
  isLostOpportunity: boolean;
  missedObjections: string[];
  stageMismatch: string | null;
  summary: string;
  recommendations: string[];
};

type AuditRunDetail = AuditRunRow & {
  items: AuditItemRow[];
};

type TeamMember = {
  id: string;
  name: string;
  role: string;
};

function formatWait(sec: number): string {
  if (sec < 60) return `${sec} с`;
  const min = Math.floor(sec / 60);
  if (min < 60) return sec % 60 ? `${min} мин ${sec % 60} с` : `${min} мин`;
  return min % 60 ? `${Math.floor(min / 60)} ч ${min % 60} мин` : `${min / 60} ч`;
}

function scoreClass(score: number): string {
  return score >= 75 ? "is-ok" : score >= 50 ? "is-mid" : "is-bad";
}

export default function SalesAuditPanel({
  workspaceId,
  role,
  actorId,
}: {
  workspaceId: string;
  role: "admin" | "manager" | "viewer";
  actorId: string;
}) {
  const [activeTab, setActiveTab] = useState<"chats" | "calls">("chats");
  const [runs, setRuns] = useState<AuditRunRow[]>([]);
  const [selectedRun, setSelectedRun] = useState<AuditRunDetail | null>(null);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [managerId, setManagerId] = useState(role === "manager" ? actorId : "");
  const [periodFrom, setPeriodFrom] = useState(() => periodDates("8").from);
  const [periodTo, setPeriodTo] = useState(() => periodDates("8").to);
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Прокручивается сам раздел: без фокуса на нём не работают PageDown и пробел
  const pageRef = useRef<HTMLElement>(null);
  useEffect(() => pageRef.current?.focus({ preventScroll: true }), []);

  const loadRuns = useCallback(async () => {
    try {
      const params = new URLSearchParams({ workspaceId });
      if (role === "manager") params.set("managerId", actorId);
      const res = await fetch(`/api/crm/audit?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as {
        runs?: AuditRunRow[];
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || "Не удалось загрузить аудиты");
        return;
      }
      setRuns(data.runs || []);
      if (!data.runs?.[0]) return;
      const detailRes = await fetch(
        `/api/crm/audit/${encodeURIComponent(data.runs[0].id)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: "no-store" }
      );
      const detailData = (await detailRes.json().catch(() => ({}))) as {
        run?: AuditRunDetail;
        error?: string;
      };
      if (!detailRes.ok || !detailData.run) {
        setError(detailData.error || "Не удалось загрузить последний аудит");
        return;
      }
      setSelectedRun(detailData.run);
    } catch {
      setError("Ошибка сети при загрузке аудитов");
    } finally {
      setLoading(false);
    }
  }, [workspaceId, role, actorId]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const tab = new URLSearchParams(window.location.search).get("tab");
      if (tab === "calls") setActiveTab("calls");
    }
  }, []);

  const switchTab = (next: "chats" | "calls") => {
    setActiveTab(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (next === "calls") url.searchParams.set("tab", "calls");
      else url.searchParams.delete("tab");
      window.history.replaceState({}, "", url.toString());
    }
  };

  useEffect(() => {
    void loadRuns();
    if (role === "admin") {
      void fetch(`/api/crm/team?workspaceId=${encodeURIComponent(workspaceId)}`)
        .then((r) => r.json())
        .then((d: { users?: TeamMember[] }) => {
          if (d.users) setTeam(d.users);
        })
        .catch(() => {});
    }
  }, [loadRuns, role, workspaceId]);

  const handleRunAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    const bounds = periodBounds(periodFrom, periodTo);
    if (!bounds) {
      setError("Выберите обе даты периода");
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await fetch("/api/crm/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          periodFrom: bounds.from,
          periodTo: bounds.to,
          managerId: managerId || null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        run?: AuditRunDetail;
        error?: string;
      };
      if (!res.ok || !data.run) {
        setError(data.error || "Ошибка запуска аудита");
        return;
      }
      setSelectedRun(data.run);
      await loadRuns();
    } catch {
      setError("Ошибка сети при запуске аудита");
    } finally {
      setRunning(false);
    }
  };

  return (
    <section ref={pageRef} tabIndex={-1} className="maudit-page" aria-label="AI-аудит продаж">
      <div className="maudit-wrap">
        <header className="maudit-head">
          <div>
            <h1>AI-аудит продаж</h1>
            <p>Разбор переписок и звонков: где потеряли заявку и что сказать лучше</p>
          </div>
          <div className="mcat-tabs" role="group" aria-label="Что разбираем">
            <button
              type="button"
              className="mcat-tab"
              aria-pressed={activeTab === "chats"}
              onClick={() => switchTab("chats")}
            >
              Переписки
            </button>
            <button
              type="button"
              className="mcat-tab"
              aria-pressed={activeTab === "calls"}
              onClick={() => switchTab("calls")}
            >
              Звонки
            </button>
          </div>
        </header>

        {activeTab === "calls" ? (
          <SalesCallsAuditTab workspaceId={workspaceId} role={role} actorId={actorId} team={team} />
        ) : (
          <>
            <AuditNotes error={error} onClose={() => setError(null)} />

            {role === "admin" && (
              <form onSubmit={handleRunAudit} className="mteam-card maudit-fields">
                <label>
                  <span className="mcat-label">Период с</span>
                  <input
                    type="date"
                    className="mcat-input"
                    value={periodFrom}
                    onChange={(e) => setPeriodFrom(e.target.value)}
                  />
                </label>
                <label>
                  <span className="mcat-label">Период по</span>
                  <input
                    type="date"
                    className="mcat-input"
                    value={periodTo}
                    onChange={(e) => setPeriodTo(e.target.value)}
                  />
                </label>
                <div>
                  <span className="mcat-label">Менеджер</span>
                  <StyledDropdown
                    value={managerId}
                    onChange={setManagerId}
                    className="mads-select"
                    options={[
                      { value: "", label: "Весь отдел" },
                      ...team.map((m) => ({ value: m.id, label: m.name })),
                    ]}
                  />
                </div>
                <button type="submit" disabled={running} className="mcat-btn mcat-btn--primary">
                  <Play size={16} aria-hidden="true" />
                  {running ? "Анализируем…" : "Запустить аудит"}
                </button>
              </form>
            )}

            {!selectedRun && loading && (
              <div className="mads-skeleton" role="status" aria-label="Загружаем аудит" />
            )}

            {!selectedRun && !loading && !error && (
              <div className="mteam-card mads-empty">
                Аудитов пока нет.
                {role === "admin" && " Выберите период и запустите первый."}
              </div>
            )}

            {selectedRun && (
              <>
                <section className="maudit-section">
                  <div className="mteam-head">
                    <div>
                      <h2>Последний аудит</h2>
                      <p className="mteam-sub">
                        {new Date(selectedRun.createdAt).toLocaleString("ru-RU", {
                          day: "numeric",
                          month: "long",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                        {runs.length > 1 && ` · всего запусков: ${runs.length}`}
                      </p>
                    </div>
                    <a
                      href={`/api/crm/audit/${encodeURIComponent(selectedRun.id)}/export?workspaceId=${encodeURIComponent(workspaceId)}`}
                      className="mcat-btn mcat-btn--quiet"
                    >
                      <Download size={16} aria-hidden="true" />
                      Скачать CSV
                    </a>
                  </div>
                  <dl className="mteam-stats">
                    <div>
                      <dt>Общий балл</dt>
                      <dd
                        className={selectedRun.totalConversations ? scoreClass(selectedRun.overallScore) : ""}
                      >
                        {selectedRun.totalConversations ? `${selectedRun.overallScore}/100` : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>Средний первый ответ</dt>
                      <dd>
                        {selectedRun.avgFirstResponseSec !== null
                          ? formatWait(selectedRun.avgFirstResponseSec)
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>Потерянные заявки</dt>
                      <dd className={selectedRun.lostOpportunitiesCount ? "is-bad" : ""}>
                        {selectedRun.lostOpportunitiesCount}
                      </dd>
                    </div>
                    <div>
                      <dt>Разобрано диалогов</dt>
                      <dd>{selectedRun.totalConversations}</dd>
                    </div>
                  </dl>
                </section>

                {selectedRun.items.length === 0 ? (
                  <div className="mteam-card mads-empty">За выбранный период диалогов не нашлось.</div>
                ) : (
                  <div
                    className="mads-table maudit-chats"
                    tabIndex={0}
                    role="region"
                    aria-label="Разобранные диалоги"
                  >
                    <table>
                      <thead>
                        <tr>
                          <th>Диалог</th>
                          <th className="is-num">Балл</th>
                          <th className="is-num">Первый ответ</th>
                          <th>Заявка</th>
                          <th>Пропущенные возражения</th>
                          <th>Итог и советы</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedRun.items.map((item) => (
                          <tr key={item.id}>
                            <td>
                              <a
                                href={`/sales?tab=chats&conversationId=${encodeURIComponent(item.conversationId)}`}
                              >
                                Открыть чат
                              </a>
                              <small>{item.conversationId.slice(0, 8)}</small>
                            </td>
                            <td className="is-num">
                              <strong className={scoreClass(item.score)}>{item.score}</strong>
                            </td>
                            <td className="is-num">
                              {item.firstResponseSec !== null
                                ? formatWait(item.firstResponseSec)
                                : "нет ответа"}
                            </td>
                            <td>
                              {item.isLostOpportunity ? (
                                <span className="mteam-tag mteam-tag--bad">Потеряна</span>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td>{item.missedObjections.length ? item.missedObjections.join(", ") : "—"}</td>
                            <td>
                              {item.summary}
                              {item.recommendations.length > 0 && (
                                <ul>
                                  {item.recommendations.map((rec, i) => (
                                    <li key={i}>{rec}</li>
                                  ))}
                                </ul>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
