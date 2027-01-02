"use client";

import { ArrowLeft, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import AdsNote from "@/components/ads/AdsNote";
import { SaveRow } from "@/components/agent/AgentControls";
import {
  CHANNEL_LABELS,
  FIT_LABELS,
  formatLeadDate,
  parseAdminLeadRow,
  type AdminLeadItem,
} from "@/lib/admin-leads";
import { LEAD_STATUSES, LEAD_STATUS_LABELS, type LeadStatusValue } from "@/lib/lead-status";

const DEFAULT_AVATAR = "/channels/default-avatar.svg";
const NOTES_MAX = 20_000;
const OFFLINE = "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";

type Reply = { status: number; lead: AdminLeadItem | null; error: string };

async function request(url: string, patch?: Record<string, unknown>): Promise<Reply> {
  try {
    const res = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...(patch && {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      lead?: Record<string, unknown>;
      error?: string;
    };
    return {
      status: res.ok && !data.lead ? 500 : res.status,
      lead: data.lead ? parseAdminLeadRow(data.lead) : null,
      error: data.error || "Сервер не ответил как нужно. Попробуйте ещё раз.",
    };
  } catch {
    return { status: 0, lead: null, error: OFFLINE };
  }
}

export default function AdminLeadDetail({
  leadId,
  workspaceId,
  canEdit,
  chatsEnabled,
}: {
  leadId: string;
  /** То же пространство, для которого страница проверила доступ */
  workspaceId: string;
  canEdit: boolean;
  chatsEnabled: boolean;
}) {
  const path = `/api/admin/leads/${encodeURIComponent(leadId)}`;
  const query = `?workspaceId=${encodeURIComponent(workspaceId)}`;
  const url = path + query;
  const [lead, setLead] = useState<AdminLeadItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [avatarFailed, setAvatarFailed] = useState(false);

  const [savingStatus, setSavingStatus] = useState<LeadStatusValue | null>(null);
  const [statusError, setStatusError] = useState("");

  // base: текст на сервере, от которого пишет менеджер
  const [base, setBase] = useState("");
  const [draft, setDraft] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesError, setNotesError] = useState("");
  const [notesSaved, setNotesSaved] = useState(false);
  const dirty = draft !== base;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    const reply = await request(url);
    if (reply.status === 200 && reply.lead) {
      setLead(reply.lead);
      setBase(reply.lead.notes || "");
      setDraft(reply.lead.notes || "");
    } else {
      setLoadError(reply.error);
    }
    setLoading(false);
  }, [url]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function updateStatus(status: LeadStatusValue) {
    if (!lead || status === lead.status) return;
    setSavingStatus(status);
    setStatusError("");
    const reply = await request(url, { status });
    // Меняем только статус: обращения в поле могли править
    if (reply.status === 200) setLead((prev) => prev && { ...prev, status });
    else setStatusError(reply.error);
    setSavingStatus(null);
  }

  async function saveNotes() {
    const text = draft.trim();
    setSavingNotes(true);
    setNotesError("");
    setNotesSaved(false);
    const reply = await request(url, { notes: text, notesBase: base });
    const current = reply.lead?.notes || "";
    // Прошлая попытка могла сохраниться, хотя ответ до нас не дошёл: свой же текст второй раз не добавляем
    const alreadySaved =
      reply.status === 409 &&
      reply.lead !== null &&
      (current === text || (text.length > base.length && current.startsWith(text)));
    if (reply.status === 200 || alreadySaved) {
      setBase(current);
      setDraft(current);
      setNotesSaved(true);
    } else if (reply.status === 409 && reply.lead) {
      const added = (current.startsWith(base) ? current.slice(base.length) : current).trim();
      setBase(current);
      setDraft([text, added].filter(Boolean).join("\n\n"));
      setNotesError(
        added
          ? "Пока вы писали, в обращениях появился новый текст. Он добавлен в конец: проверьте и сохраните ещё раз."
          : "Пока вы писали, обращения изменил кто-то ещё. Проверьте текст и сохраните ещё раз."
      );
    } else {
      setNotesError(reply.error);
    }
    setSavingNotes(false);
  }

  const back = (
    <a href="/crm" className="mlead-back">
      <ArrowLeft className="inline" size={16} aria-hidden="true" /> К списку CRM
    </a>
  );

  if (!lead) {
    return (
      <section className="maudit-page" aria-label="Заявка">
        <div className="maudit-wrap mlead">
          {back}
          {loading ? (
            <p className="maudit-hint" role="status">
              <LoaderCircle className="mads-spin inline" size={16} aria-hidden="true" /> Загружаем заявку…
            </p>
          ) : (
            <>
              <AdsNote tone="error">{loadError}</AdsNote>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet justify-self-start"
                onClick={() => void load()}
              >
                Попробовать ещё раз
              </button>
            </>
          )}
        </div>
      </section>
    );
  }

  const fit = lead.quizFit ? (FIT_LABELS[lead.quizFit] ?? lead.quizFit) : "";
  const contacts = [
    { label: "Телефон", value: lead.phone, href: `tel:${lead.phone}` },
    { label: "Email", value: lead.email, href: `mailto:${lead.email}` },
    { label: "Имя в канале", value: lead.username && `@${lead.username.replace(/^@/, "")}` },
    { label: "Канал", value: lead.channel && (CHANNEL_LABELS[lead.channel] ?? lead.channel) },
    { label: "Источник", value: lead.source },
    { label: "ID в канале", value: lead.platformUserId },
    {
      label: "Telegram ID",
      value: lead.telegramUserId === lead.platformUserId ? null : lead.telegramUserId,
    },
  ].filter((item) => item.value);

  return (
    <section className="maudit-page" aria-label="Заявка">
      <div className="maudit-wrap mlead">
        {back}
        <header className="mlead-head">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={avatarFailed ? DEFAULT_AVATAR : `${path}/avatar${query}`}
            alt=""
            onError={() => setAvatarFailed(true)}
            draggable={false}
          />
          <div>
            <h1>{lead.name}</h1>
            <p>
              {[`Заявка №${lead.shortId}`, formatLeadDate(lead.createdAt), fit].filter(Boolean).join(" · ")}
            </p>
          </div>
          {chatsEnabled && lead.conversationId && (
            <a
              href={`/sales?tab=chats&conversationId=${encodeURIComponent(lead.conversationId)}`}
              className="mcat-btn mcat-btn--primary"
            >
              Открыть диалог
            </a>
          )}
        </header>

        <section className="mteam-card maudit-stack">
          <h2>Статус</h2>
          {canEdit ? (
            <div className="mtool-chips" role="group" aria-label="Статус заявки">
              {LEAD_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                  aria-pressed={status === lead.status}
                  disabled={savingStatus !== null}
                  onClick={() => void updateStatus(status)}
                >
                  {savingStatus === status && (
                    <LoaderCircle className="mads-spin" size={15} aria-hidden="true" />
                  )}
                  {LEAD_STATUS_LABELS[status]}
                </button>
              ))}
            </div>
          ) : (
            <p>{LEAD_STATUS_LABELS[lead.status]}</p>
          )}
          {statusError && <AdsNote tone="error">Статус не изменён. {statusError}</AdsNote>}
        </section>

        <section className="mteam-card maudit-stack">
          <h2>Контакты</h2>
          {contacts.length ? (
            <dl className="mlead-facts">
              {contacts.map((item) => (
                <div key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.href ? <a href={item.href}>{item.value}</a> : item.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="maudit-hint">Контактов нет</p>
          )}
        </section>

        {!!lead.quizAnswers?.length && (
          <section className="mteam-card maudit-stack">
            <h2>Ответы на квиз</h2>
            <dl className="mlead-facts mlead-facts--wide">
              {lead.quizAnswers.map((a, i) => (
                <div key={a.questionId || i}>
                  <dt>{a.question}</dt>
                  <dd>{a.option}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        <section className="mteam-card maudit-stack">
          <div>
            <h2 id="lead-notes">Обращения</h2>
            <p className="mteam-sub">Вопросы клиента и заметки AI-продавца</p>
          </div>
          <textarea
            aria-labelledby="lead-notes"
            value={draft}
            readOnly={!canEdit || savingNotes}
            onChange={(e) => {
              setDraft(e.target.value);
              setNotesSaved(false);
            }}
            maxLength={NOTES_MAX}
            placeholder="Пока пусто. Появятся после диалога с AI"
            className="mcat-input mlead-notes"
          />
          {draft.length > NOTES_MAX && (
            <p className="maudit-hint is-warn">
              Текст длиннее {NOTES_MAX.toLocaleString("ru-RU")} знаков, сократите его.
            </p>
          )}
          {notesError && <AdsNote tone="error">{notesError}</AdsNote>}
          {notesSaved && <AdsNote tone="ok">Обращения сохранены</AdsNote>}
          {canEdit && (
            <SaveRow
              dirty={dirty && draft.length <= NOTES_MAX}
              saving={savingNotes}
              onSave={() => void saveNotes()}
              onCancel={() => {
                setDraft(base);
                setNotesError("");
              }}
            />
          )}
        </section>
      </div>
    </section>
  );
}
