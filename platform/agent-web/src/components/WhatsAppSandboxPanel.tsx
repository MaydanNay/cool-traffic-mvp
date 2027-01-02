"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { Check, LoaderCircle, Play, RotateCcw, SendHorizontal } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import CopyButton from "@/components/sales/CopyButton";
import ToolField, { ToolChips } from "@/components/sales/ToolField";
import { adminRequest, errorText } from "@/lib/admin-request";
import {
  buildWhatsAppSandboxTrace,
  SANDBOX_AD_PRESETS,
  type SandboxStage,
  type WhatsAppSandboxTrace,
} from "@/lib/whatsapp-sandbox";

type Message = { id: number; role: "client" | "ai"; text: string; qualified?: boolean; reason?: string };
type Reply = {
  reply?: string;
  silent?: boolean;
  qualified?: boolean;
  qualificationReason?: string;
  sandboxTrace?: WhatsAppSandboxTrace;
};

const STAGES: Record<SandboxStage, string> = {
  new: "Новая",
  in_progress: "В работе",
  qualified: "Квалифицирована",
};
const DEMO_PAUSE_MS = 600;

const newUserId = () => `9${`${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-15)}`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const adOf = ({ adId, campaignId, ctwaClid, phone }: (typeof SANDBOX_AD_PRESETS)[number]) => ({
  adId,
  campaignId,
  ctwaClid,
  phone,
});

export default function WhatsAppSandboxPanel() {
  const [preset, setPreset] = useState(SANDBOX_AD_PRESETS[0]);
  const [ad, setAd] = useState(adOf(SANDBOX_AD_PRESETS[0]));
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState<"demo" | "reply" | null>(null);
  const [error, setError] = useState("");
  const [trace, setTrace] = useState<WhatsAppSandboxTrace | null>(null);

  const userId = useRef("");
  const lastId = useRef(0);
  /** Номер диалога: ответ на прошлый диалог в новый не попадёт */
  const run = useRef(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages, busy]);
  useEffect(() => {
    const token = run;
    return () => {
      token.current += 1;
    };
  }, []);

  function start(next = preset) {
    run.current += 1;
    userId.current = newUserId();
    if (next !== preset) {
      setPreset(next);
      setAd(adOf(next));
    }
    setMessages([]);
    setInput("");
    setBusy(null);
    setError("");
    setTrace(null);
    return run.current;
  }

  function say(message: Omit<Message, "id">) {
    const id = ++lastId.current;
    setMessages((now) => [...now, { ...message, id }]);
    return id;
  }

  async function demo() {
    const token = start();
    setBusy("demo");
    let stage: SandboxStage = "new";
    for (const step of preset.demoSteps) {
      say({ role: "client", text: step.user });
      await pause(DEMO_PAUSE_MS);
      if (run.current !== token) return;
      const next = buildWhatsAppSandboxTrace({
        ...ad,
        testUserId: userId.current,
        adHeadline: preset.adHeadline,
        previousStage: stage,
        qualified: Boolean(step.qualified),
        qualificationReason: step.qualificationReason,
      });
      stage = next.deal.stage;
      setTrace(next);
      say({
        role: "ai",
        text: step.assistant,
        qualified: step.qualified,
        reason: step.qualificationReason,
      });
      await pause(DEMO_PAUSE_MS);
      if (run.current !== token) return;
    }
    setBusy(null);
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    if (!userId.current) userId.current = newUserId();
    const token = run.current;
    const id = say({ role: "client", text });
    setInput("");
    setError("");
    setBusy("reply");
    try {
      const data = await adminRequest<Reply>("/api/admin/consultant-chat", {
        method: "POST",
        json: {
          message: text,
          userId: userId.current,
          sandbox: {
            enabled: true,
            ...ad,
            adHeadline: preset.adHeadline,
            previousStage: trace?.deal.stage ?? "new",
            alreadyQualified: trace?.deal.stage === "qualified",
          },
        },
      });
      if (run.current !== token) return;
      if (data.sandboxTrace) setTrace(data.sandboxTrace);
      say({
        role: "ai",
        text: data.silent ? "Без ответа: сработало ключевое слово." : data.reply || "Пустой ответ.",
        qualified: data.qualified,
        reason: data.qualificationReason,
      });
    } catch (err) {
      if (run.current !== token) return;
      // Сообщение не ушло: возвращаем его в поле, набранное за это время остаётся следом
      setMessages((now) => now.filter((m) => m.id !== id));
      setInput((draft) => [text, draft.trim()].filter(Boolean).join(" "));
      setError(errorText(err));
    } finally {
      if (run.current === token) setBusy(null);
    }
  }

  const stage = trace?.deal.stage;
  const ready = Boolean(trace?.capi.ready);
  const payload = trace?.capi.payload ? JSON.stringify(trace.capi.payload, null, 2) : "";
  const steps = [
    {
      title: "Клиент пришёл с рекламы",
      done: Boolean(trace),
      text: trace
        ? `Объявление ${trace.inbound.adId || "не указано"}, метка клика ${trace.inbound.ctwaClid || "не указана"}`
        : "Ждём первое сообщение",
    },
    {
      title: "Сделка в CRM",
      done: Boolean(trace),
      text: stage ? STAGES[stage] : "Появится после первого сообщения",
    },
    {
      title: "AI квалифицировал клиента",
      done: stage === "qualified",
      text:
        stage === "qualified"
          ? trace?.deal.note || "Клиент подходит"
          : trace
            ? "AI ещё уточняет задачу"
            : "Когда станет ясна задача клиента",
    },
    {
      title: "Событие для Meta",
      done: ready,
      text: ready
        ? trace?.capi.deduplicated
          ? "Повтор: второй раз событие не уйдёт"
          : "Событие Lead готово. В песочнице не отправляется"
        : "После квалификации",
    },
  ];

  return (
    <div className="msand maudit mteam">
      <section className="mteam-card msand-chat">
        <div className="maudit-stack">
          <div className="mteam-head">
            <div>
              <h2>Переписка</h2>
              <p className="mteam-sub">Объявление: {preset.adHeadline}</p>
            </div>
            <div className="mteam-actions">
              <button
                type="button"
                className="mcat-btn mcat-btn--primary"
                disabled={busy !== null}
                onClick={() => void demo()}
              >
                {busy === "demo" ? (
                  <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />
                ) : (
                  <Play size={16} aria-hidden="true" />
                )}
                {busy === "demo" ? "Идёт показ…" : "Показать пример"}
              </button>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet"
                disabled={!messages.length && !error}
                onClick={() => start()}
              >
                <RotateCcw size={16} aria-hidden="true" /> Сначала
              </button>
            </div>
          </div>
          <ToolChips
            label="Реклама"
            options={SANDBOX_AD_PRESETS}
            value={preset.id}
            onChange={(id) => {
              const next = SANDBOX_AD_PRESETS.find((p) => p.id === id);
              if (next && next !== preset) start(next);
            }}
          />
          <details>
            <summary className="maudit-link">Параметры рекламы</summary>
            <div className="maudit-fields mt-2">
              <ToolField
                id="sb-ad"
                label="ID объявления (ad_id)"
                maxLength={64}
                value={ad.adId}
                onChange={(adId) => setAd({ ...ad, adId })}
              />
              <ToolField
                id="sb-campaign"
                label="ID кампании (campaign_id)"
                maxLength={64}
                value={ad.campaignId}
                onChange={(campaignId) => setAd({ ...ad, campaignId })}
              />
              <ToolField
                id="sb-clid"
                label="Метка клика (ctwa_clid)"
                maxLength={200}
                value={ad.ctwaClid}
                onChange={(ctwaClid) => setAd({ ...ad, ctwaClid })}
              />
              <ToolField
                id="sb-phone"
                label="Телефон клиента"
                maxLength={40}
                value={ad.phone}
                onChange={(phone) => setAd({ ...ad, phone })}
              />
            </div>
          </details>
        </div>

        <div ref={list} className="msand-list" role="log" aria-label="Переписка" tabIndex={0}>
          {messages.length === 0 && (
            <p className="msand-empty">Посмотрите пример или напишите как клиент: ответит ваш AI-продавец.</p>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`msales-msg msales-msg--${m.role}`}>
              {m.text}
              {m.qualified && (
                <p className="msand-mark">
                  <Check size={14} aria-hidden="true" /> Квалифицирован{m.reason && `: ${m.reason}`}
                </p>
              )}
            </div>
          ))}
          {busy === "reply" && <p className="maudit-hint">AI-продавец пишет…</p>}
        </div>

        {error && <AdsNote tone="error">{error}</AdsNote>}
        <form onSubmit={(e) => void send(e)} className="maudit-line">
          <input
            value={input}
            maxLength={4000}
            disabled={busy === "demo"}
            aria-label="Сообщение от клиента"
            placeholder="Напишите как клиент"
            onChange={(e) => setInput(e.target.value)}
            className="mcat-input"
          />
          <button
            type="submit"
            className="mcat-btn mcat-btn--primary"
            aria-label="Отправить"
            disabled={!input.trim() || busy !== null}
          >
            <SendHorizontal size={18} aria-hidden="true" />
          </button>
        </form>
      </section>

      <div className="mtool-main">
        <section className="mteam-card">
          <h2>Что происходит с заявкой</h2>
          <ol className="msand-steps" aria-live="polite">
            {steps.map((s, i) => (
              <li key={s.title} data-done={s.done}>
                <i aria-hidden="true">{s.done ? <Check size={15} /> : i + 1}</i>
                <div>
                  <strong>{s.title}</strong>
                  <p>{s.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
        {payload && (
          <section className="mteam-card maudit-stack">
            <div className="mscript-head">
              <div>
                <h2>Данные для Meta</h2>
                <p className="mteam-sub">Телефон зашифрован, как требует Meta.</p>
              </div>
              <CopyButton text={payload} title="Копировать данные для Meta" />
            </div>
            <pre className="maudit-code" tabIndex={0}>
              {payload}
            </pre>
          </section>
        )}
      </div>
    </div>
  );
}
