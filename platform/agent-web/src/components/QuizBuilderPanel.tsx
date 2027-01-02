"use client";

import { useMemo, useState } from "react";
import { Check, Copy, ExternalLink, Plus, Trash2, X } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import { NumberInput, SaveRow } from "@/components/agent/AgentControls";
import { ConfirmDialog, useCopy } from "@/components/agent/AgentDialog";
import StyledDropdown from "@/components/StyledDropdown";
import { adminRequest, errorText } from "@/lib/admin-request";
import {
  BUILT_IN_QUIZZES,
  buildMetaAdQuizUrl,
  type QuizDefinition,
  type QuizQuestion,
  quizProblem,
} from "@/lib/quiz-funnel";

type Reply = { quiz?: QuizDefinition; quizzes?: QuizDefinition[]; resetToBuiltIn?: boolean };
type Confirm = { title: string; text: string; action?: string; run: () => void };

const MAX_QUESTIONS = 8;
const MAX_OPTIONS = 6;
const uid = () => Math.random().toString(36).slice(2, 7);
const isTemplate = (slug: string) => BUILT_IN_QUIZZES.some((q) => q.slug === slug);

function blankQuiz(): QuizDefinition {
  return {
    slug: `quiz-${uid()}`,
    title: "Новый квиз",
    niche: "Услуги",
    badge: "Расчёт за 1 минуту",
    headline: "Рассчитайте стоимость и получите персональный план за 1 минуту",
    subheadline: "Ответьте на несколько коротких вопросов и заберите бонус.",
    bonusText: "Бонус: бесплатный разбор вашей задачи",
    ctaLabel: "Получить расчёт",
    estimatedMinutes: "1 минута",
    qualificationThreshold: 55,
    estimatedDealValueKzt: 150000,
    capiMode: "qualified_only",
    whatsappPhone: "",
    thankYouTitle: "Заявка принята!",
    thankYouBody: "Мы изучим ответы и свяжемся с вами в ближайшее время.",
    questions: [
      {
        id: "q-1",
        title: "Какая у вас задача?",
        options: [
          { id: "o-1", label: "Нужен результат в этом месяце", score: 30 },
          { id: "o-2", label: "Пока изучаю варианты", score: 10 },
        ],
      },
      {
        id: "q-2",
        title: "Какой бюджет рассматриваете?",
        options: [
          { id: "o-1", label: "Готов к запуску", score: 35 },
          { id: "o-2", label: "Минимальный, на пробу", score: 15 },
        ],
      },
    ],
  };
}

export default function QuizBuilderPanel({
  workspaceId,
  initialQuizzes,
  origin,
}: {
  workspaceId: string;
  initialQuizzes: QuizDefinition[];
  origin: string;
}) {
  const [quizzes, setQuizzes] = useState(initialQuizzes);
  /** Сохранённая версия; для нового квиза null */
  const [saved, setSaved] = useState<QuizDefinition | null>(initialQuizzes[0] ?? null);
  /** С чем сравниваем правки: сохранённый квиз или заготовка нового */
  const [base, setBase] = useState<QuizDefinition>(() => initialQuizzes[0] ?? blankQuiz());
  const [draft, setDraft] = useState(base);
  const [utm, setUtm] = useState("");
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const { copied, failed, copy } = useCopy();

  const changed = JSON.stringify(draft) !== JSON.stringify(base);
  const template = Boolean(saved && isTemplate(saved.slug));
  const canDelete = Boolean(saved && !saved.isBuiltIn);
  const maxScore = useMemo(
    () => draft.questions.reduce((sum, q) => sum + Math.max(0, ...q.options.map((o) => o.score || 0)), 0),
    [draft.questions]
  );

  const ws = workspaceId === "default" ? "" : `?ws=${encodeURIComponent(workspaceId)}`;
  const adUrl = saved
    ? buildMetaAdQuizUrl({ origin, slug: saved.slug, workspaceId, utmCampaign: utm || saved.slug })
    : "";

  function set(patch: Partial<QuizDefinition>) {
    setNote(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  }
  const setQuestions = (questions: QuizQuestion[]) => set({ questions });
  const setQuestion = (index: number, patch: Partial<QuizQuestion>) =>
    setQuestions(draft.questions.map((q, i) => (i === index ? { ...q, ...patch } : q)));

  function start(quiz: QuizDefinition | null) {
    const next = quiz ?? blankQuiz();
    setSaved(quiz);
    setBase(next);
    setDraft(next);
  }

  function open(quiz: QuizDefinition | null) {
    start(quiz);
    setUtm("");
    setNote(null);
  }

  function choose(quiz: QuizDefinition | null) {
    if (quiz && quiz.slug === saved?.slug) return;
    if (!changed) return open(quiz);
    setConfirm({
      title: "Не сохранять правки?",
      text: `Правки в квизе «${draft.title || "Без названия"}» пропадут.`,
      action: "Не сохранять",
      run: () => open(quiz),
    });
  }

  function accept(data: Reply, slug: string) {
    const list = data.quizzes ?? quizzes;
    setQuizzes(list);
    start(list.find((q) => q.slug === slug) ?? list[0] ?? null);
  }

  async function save() {
    const problem =
      quizProblem(draft) ??
      (draft.slug !== saved?.slug && quizzes.some((q) => q.slug === draft.slug)
        ? "Квиз с таким адресом уже есть. Укажите другой адрес."
        : null);
    if (problem) {
      setNote({ tone: "error", text: problem });
      return;
    }
    setBusy("save");
    setNote(null);
    try {
      const data = await adminRequest<Reply>("/api/ads/quizzes", {
        method: "POST",
        json: { workspaceId, quiz: draft, previousSlug: saved?.slug ?? null },
      });
      accept(data, data.quiz?.slug ?? draft.slug);
      setNote({ tone: "ok", text: "Сохранено, квиз уже открывается по ссылке." });
    } catch (e) {
      setNote({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function remove(slug: string) {
    setBusy("delete");
    setNote(null);
    try {
      const params = new URLSearchParams({ workspaceId, slug });
      const data = await adminRequest<Reply>(`/api/ads/quizzes?${params}`, { method: "DELETE" });
      accept(data, slug);
      setNote({ tone: "ok", text: data.resetToBuiltIn ? "Шаблон снова исходный." : "Квиз удалён." });
    } catch (e) {
      setNote({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  const text = (
    key:
      "title" | "niche" | "badge" | "headline" | "bonusText" | "ctaLabel" | "thankYouTitle" | "whatsappPhone",
    label: string,
    maxLength: number,
    placeholder?: string
  ) => (
    <div>
      <label className="mcat-label" htmlFor={`qz-${key}`}>
        {label}
      </label>
      <input
        id={`qz-${key}`}
        value={draft[key] ?? ""}
        maxLength={maxLength}
        placeholder={placeholder}
        inputMode={key === "whatsappPhone" ? "tel" : undefined}
        onChange={(e) => set({ [key]: e.target.value })}
        className="mcat-input"
      />
    </div>
  );
  const area = (key: "subheadline" | "thankYouBody", label: string) => (
    <div>
      <label className="mcat-label" htmlFor={`qz-${key}`}>
        {label}
      </label>
      <textarea
        id={`qz-${key}`}
        rows={3}
        value={draft[key]}
        maxLength={320}
        onChange={(e) => set({ [key]: e.target.value })}
        className="mcat-input"
      />
    </div>
  );

  return (
    <div className="mtool maudit mteam">
      <aside className="mtool-side" aria-label="Список квизов">
        <button
          type="button"
          className="mcat-btn mcat-btn--quiet"
          disabled={busy !== null}
          onClick={() => choose(null)}
        >
          <Plus size={16} aria-hidden="true" /> Новый квиз
        </button>
        <div className="mquiz-list">
          {!saved && (
            <button type="button" className="maudit-call" aria-pressed="true">
              <span className="maudit-call__top">
                <strong>{draft.title || "Без названия"}</strong>
              </span>
              <span className="maudit-call__meta">Ещё не сохранён</span>
            </button>
          )}
          {quizzes.map((q) => (
            <button
              key={q.slug}
              type="button"
              className="maudit-call"
              aria-pressed={q.slug === saved?.slug}
              disabled={busy !== null}
              onClick={() => choose(q)}
            >
              <span className="maudit-call__top">
                <strong>{q.title}</strong>
              </span>
              <span className="maudit-call__meta">
                {q.isBuiltIn ? "Шаблон" : isTemplate(q.slug) ? "Шаблон, изменён" : `/quiz/${q.slug}`}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <div className="mtool-main">
        <section className="mteam-card maudit-stack">
          <div className="mteam-head">
            <div>
              <h2>Ссылка для рекламы</h2>
              <p className="mteam-sub">
                {saved
                  ? "Вставьте в поле «URL сайта» объявления. Метки в скобках Meta заменит сама."
                  : "Появится, когда сохраните квиз."}
              </p>
            </div>
            {saved && (
              <a
                className="mcat-btn mcat-btn--quiet"
                href={`${origin}/quiz/${encodeURIComponent(saved.slug)}${ws}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                Открыть квиз <ExternalLink size={15} aria-hidden="true" />
              </a>
            )}
          </div>
          {saved && (
            <>
              {failed && <AdsNote tone="error">Браузер не дал скопировать. Выделите ссылку вручную.</AdsNote>}
              <div className="maudit-line magent-line">
                <input
                  readOnly
                  aria-label="Ссылка для рекламы"
                  value={adUrl}
                  onFocus={(e) => e.target.select()}
                  className="mcat-input"
                />
                <button type="button" className="mcat-btn mcat-btn--quiet" onClick={() => void copy(adUrl)}>
                  {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                  <span aria-live="polite">{copied ? "Скопировано" : "Копировать"}</span>
                </button>
              </div>
              <div>
                <label className="mcat-label" htmlFor="qz-utm">
                  Метка кампании (utm_campaign)
                </label>
                <input
                  id="qz-utm"
                  value={utm}
                  maxLength={80}
                  placeholder={saved.slug}
                  onChange={(e) => setUtm(e.target.value)}
                  className="mcat-input"
                />
              </div>
            </>
          )}
        </section>

        <fieldset disabled={busy !== null} className="mtool-fields">
          <section className="mteam-card maudit-stack">
            <h2>Квиз</h2>
            <div className="maudit-fields maudit-fields--wide mquiz-top">
              {text("title", "Название, видно в CRM", 120)}
              {text("niche", "Ниша", 100)}
              <div>
                <label className="mcat-label" htmlFor="qz-slug">
                  Адрес: /quiz/…
                </label>
                <input
                  id="qz-slug"
                  value={draft.slug}
                  maxLength={63}
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })}
                  className="mcat-input"
                />
                {saved && draft.slug !== saved.slug && (
                  <p className="maudit-hint is-warn mt-2">
                    Сохранится как новый квиз. Прежний /quiz/{saved.slug} останется.
                  </p>
                )}
              </div>
            </div>
          </section>

          <section className="mteam-card maudit-stack">
            <h2>Первый экран</h2>
            {text("headline", "Заголовок", 180)}
            {area("subheadline", "Подзаголовок")}
            <div className="maudit-fields maudit-fields--wide">
              {text("badge", "Плашка над заголовком", 80)}
              {text("bonusText", "Бонус", 180)}
            </div>
          </section>

          <section className="mteam-card maudit-stack">
            <div className="mteam-head">
              <div>
                <h2>Вопросы</h2>
                <p className="mteam-sub">
                  {maxScore > 0
                    ? `Чем горячее ответ, тем больше баллов. Максимум ${maxScore}.`
                    : "Поставьте баллы хотя бы одному ответу, иначе заявки не оценить."}
                </p>
              </div>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet"
                disabled={draft.questions.length >= MAX_QUESTIONS}
                onClick={() =>
                  setQuestions([
                    ...draft.questions,
                    {
                      id: `q-${uid()}`,
                      title: "",
                      options: [
                        { id: `o-${uid()}`, label: "", score: 25 },
                        { id: `o-${uid()}`, label: "", score: 10 },
                      ],
                    },
                  ])
                }
              >
                <Plus size={16} aria-hidden="true" /> Вопрос
              </button>
            </div>
            {draft.questions.map((q, qi) => (
              <div key={q.id} className="mquiz-question" role="group" aria-label={`Вопрос ${qi + 1}`}>
                <div className="mquiz-row">
                  <input
                    value={q.title}
                    maxLength={160}
                    aria-label={`Вопрос ${qi + 1}`}
                    placeholder={`Вопрос ${qi + 1}`}
                    onChange={(e) => setQuestion(qi, { title: e.target.value })}
                    className="mcat-input mquiz-title"
                  />
                  <button
                    type="button"
                    className="magent-icon mteam-danger"
                    title="Удалить вопрос"
                    aria-label={`Удалить вопрос ${qi + 1}`}
                    disabled={draft.questions.length <= 2}
                    onClick={() => setQuestions(draft.questions.filter((_, i) => i !== qi))}
                  >
                    <Trash2 size={17} aria-hidden="true" />
                  </button>
                </div>
                <div className="mquiz-row mquiz-cols" aria-hidden="true">
                  <span>Ответы</span>
                  <span>Баллы</span>
                </div>
                {q.options.map((o, oi) => {
                  const setOption = (patch: Partial<typeof o>) =>
                    setQuestion(qi, {
                      options: q.options.map((x, i) => (i === oi ? { ...x, ...patch } : x)),
                    });
                  return (
                    <div key={o.id} className="mquiz-row mquiz-option">
                      <input
                        value={o.label}
                        maxLength={120}
                        aria-label={`Ответ ${oi + 1}`}
                        placeholder={`Ответ ${oi + 1}`}
                        onChange={(e) => setOption({ label: e.target.value })}
                        className="mcat-input"
                      />
                      <span aria-hidden="true">Баллы</span>
                      <NumberInput
                        max={100}
                        value={o.score}
                        aria-label={`Баллы за ответ ${oi + 1}`}
                        onChange={(score) => setOption({ score })}
                        className="mcat-input mquiz-score"
                      />
                      <button
                        type="button"
                        className="magent-icon"
                        title="Удалить ответ"
                        aria-label={`Удалить ответ ${oi + 1}`}
                        disabled={q.options.length <= 2}
                        onClick={() => setQuestion(qi, { options: q.options.filter((_, i) => i !== oi) })}
                      >
                        <X size={17} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
                {q.options.length < MAX_OPTIONS && (
                  <button
                    type="button"
                    className="maudit-link"
                    onClick={() =>
                      setQuestion(qi, {
                        options: [...q.options, { id: `o-${uid()}`, label: "", score: 10 }],
                      })
                    }
                  >
                    <Plus size={15} aria-hidden="true" /> Ответ
                  </button>
                )}
              </div>
            ))}
          </section>

          <section className="mteam-card maudit-stack">
            <h2>После ответов</h2>
            <div className="maudit-fields maudit-fields--wide">
              {text("ctaLabel", "Кнопка отправки", 60)}
              {text("whatsappPhone", "WhatsApp для кнопки", 24, "+7 777 123 45 67")}
            </div>
            {text("thankYouTitle", "Заголовок после заявки", 120)}
            {area("thankYouBody", "Текст после заявки")}
          </section>

          <section className="mteam-card maudit-stack">
            <div>
              <h2>Оценка заявки</h2>
              <p className="mteam-sub">
                Набрал порог: заявка попадает в CRM сразу как квалифицированная
                {maxScore > 0 && draft.qualificationThreshold >= 0
                  ? ` (от ${Math.ceil((maxScore * draft.qualificationThreshold) / 100)} из ${maxScore} баллов)`
                  : ""}
                .
              </p>
            </div>
            <div className="maudit-fields">
              <div>
                <label className="mcat-label" htmlFor="qz-threshold">
                  Порог, %
                </label>
                <NumberInput
                  id="qz-threshold"
                  max={100}
                  value={draft.qualificationThreshold}
                  onChange={(qualificationThreshold) => set({ qualificationThreshold })}
                />
              </div>
              <div>
                <label className="mcat-label" htmlFor="qz-deal">
                  Примерный чек, ₸
                </label>
                <NumberInput
                  id="qz-deal"
                  step="any"
                  value={draft.estimatedDealValueKzt}
                  onChange={(estimatedDealValueKzt) => set({ estimatedDealValueKzt })}
                />
              </div>
              <div>
                <span className="mcat-label">Отправлять в Meta</span>
                <StyledDropdown
                  className="mads-select"
                  disabled={busy !== null}
                  value={draft.capiMode}
                  onChange={(v) => set({ capiMode: v === "all_leads" ? "all_leads" : "qualified_only" })}
                  options={[
                    { value: "qualified_only", label: "Только набравших порог" },
                    { value: "all_leads", label: "Все заявки" },
                  ]}
                />
              </div>
            </div>
          </section>
        </fieldset>

        <div className="mquiz-save">
          {note && <AdsNote tone={note.tone}>{note.text}</AdsNote>}
          <div className="maudit-row maudit-row--between">
            <SaveRow
              dirty={!saved || changed}
              saving={busy === "save"}
              onSave={() => void save()}
              onCancel={saved ? () => open(saved) : undefined}
            />
            {canDelete && saved && (
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet mteam-danger"
                disabled={busy !== null}
                onClick={() =>
                  setConfirm(
                    template
                      ? {
                          title: "Вернуть исходный шаблон?",
                          text: `Все ваши правки в «${saved.title}» пропадут.`,
                          action: "Вернуть",
                          run: () => void remove(saved.slug),
                        }
                      : {
                          title: "Удалить квиз?",
                          text: `Ссылка /quiz/${saved.slug} перестанет открываться, в том числе из рекламы.`,
                          run: () => void remove(saved.slug),
                        }
                  )
                }
              >
                {busy === "delete" ? "Удаляем…" : template ? "Вернуть шаблон" : "Удалить"}
              </button>
            )}
          </div>
        </div>
      </div>

      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          text={confirm.text}
          action={confirm.action}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            confirm.run();
          }}
        />
      )}
    </div>
  );
}
