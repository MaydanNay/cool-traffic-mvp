"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Gift } from "lucide-react";
import { useBrand } from "@/components/BrandProvider";
import PublicShell from "@/components/public/PublicShell";
import { NO_CONNECTION } from "@/lib/admin-request";
import {
  buildFbcFromFbclid,
  type QuizAttribution,
  type QuizDefinition,
  quizContactProblem,
  sanitizePhoneDigits,
} from "@/lib/quiz-funnel";

/** Второе касание двойного нажатия не должно ответить на следующий вопрос */
const DOUBLE_TAP_MS = 350;

function readCookie(name: string): string | undefined {
  const value = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  try {
    return value && decodeURIComponent(value);
  } catch {
    return value;
  }
}

function readAttribution(): QuizAttribution {
  const sp = new URLSearchParams(window.location.search);
  const get = (key: string) => sp.get(key)?.trim() || undefined;
  const fbclid = get("fbclid");
  return {
    fbclid,
    fbc: readCookie("_fbc") || buildFbcFromFbclid(fbclid),
    fbp: readCookie("_fbp"),
    adId: get("ad_id"),
    campaignId: get("campaign_id"),
    utmSource: get("utm_source"),
    utmMedium: get("utm_medium"),
    utmCampaign: get("utm_campaign"),
    utmContent: get("utm_content"),
    utmTerm: get("utm_term"),
    pageUrl: window.location.href.slice(0, 300),
  };
}

export default function PublicQuizClient({
  quiz,
  workspaceId,
}: {
  quiz: QuizDefinition;
  workspaceId: string;
}) {
  const brand = useBrand();
  const total = quiz.questions.length;
  /** -1 первый экран, 0…total-1 вопросы, total контакты, total+1 спасибо */
  const [step, setStep] = useState(-1);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [website, setWebsite] = useState(""); // ловушка для ботов
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attribution = useRef<QuizAttribution>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const pressed = useRef(-DOUBLE_TAP_MS);

  useEffect(() => {
    try {
      attribution.current = readAttribution();
    } catch {
      // Браузер закрыл доступ к cookie: заявка важнее меток
    }
  }, []);

  // Новый шаг: в начало страницы, экранный диктор читает заголовок
  useEffect(() => {
    if (step < 0) return;
    heading.current?.closest("main")?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  function go(next: number) {
    setError(null);
    setStep(next);
  }

  /** Переход по нажатию: время берём у самого касания, а не после отрисовки. */
  function press(pressedAt: number, next: number) {
    pressed.current = pressedAt;
    go(next);
  }

  function answer(pressedAt: number, questionId: string, optionId: string) {
    if (pressedAt - pressed.current < DOUBLE_TAP_MS) return;
    setAnswers((prev) => ({ ...prev, [questionId]: optionId }));
    press(pressedAt, step + 1);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const problem = name.trim().length < 2 ? "Укажите ваше имя." : quizContactProblem(contact);
    setError(problem);
    if (problem) return;

    setSubmitting(true);
    try {
      const res = await fetch("/api/public/quiz-submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: quiz.slug,
          workspaceId,
          name: name.trim(),
          contact: contact.trim(),
          website,
          answers: Object.entries(answers).map(([questionId, optionId]) => ({ questionId, optionId })),
          attribution: attribution.current,
        }),
      }).catch(() => null);
      if (!res) {
        setError(NO_CONNECTION);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || "Не удалось отправить. Попробуйте ещё раз.");
        return;
      }
      go(total + 1);
    } finally {
      setSubmitting(false);
    }
  }

  const progress = step >= 0 && step <= total ? ((step + 1) / (total + 1)) * 100 : undefined;
  const back = (
    <button
      type="button"
      className="mpub-btn mpub-btn--quiet"
      disabled={submitting}
      onClick={(e) => press(e.timeStamp, step - 1)}
    >
      <ArrowLeft size={18} aria-hidden="true" /> Назад
    </button>
  );

  if (step === -1) {
    return (
      <PublicShell foot={brand.name}>
        <span className="mpub-badge">{quiz.badge}</span>
        <div className="mpub-text">
          <h1>{quiz.headline}</h1>
          <p>{quiz.subheadline}</p>
        </div>
        <Bonus text={quiz.bonusText} />
        <button type="button" className="mpub-btn" onClick={(e) => press(e.timeStamp, 0)}>
          Начать
        </button>
        <p className="mpub-note">
          {total} {total < 5 ? "вопроса" : "вопросов"}, {quiz.estimatedMinutes}
        </p>
      </PublicShell>
    );
  }

  if (step < total) {
    const question = quiz.questions[step];
    return (
      <PublicShell progress={progress} foot={brand.name}>
        <div className="mpub-text">
          <p className="mpub-note">
            Вопрос {step + 1} из {total}
          </p>
          <h2 ref={heading} tabIndex={-1}>
            {question.title}
          </h2>
          {question.subtitle && <p>{question.subtitle}</p>}
        </div>
        <div className="mpub-options">
          {question.options.map((option) => (
            <button
              key={`${question.id}:${option.id}`}
              type="button"
              className="mpub-option"
              aria-pressed={answers[question.id] === option.id}
              onClick={(e) => answer(e.timeStamp, question.id, option.id)}
            >
              <span>{option.label}</span>
              <i aria-hidden="true">{answers[question.id] === option.id && <Check size={15} />}</i>
            </button>
          ))}
        </div>
        <div>{back}</div>
      </PublicShell>
    );
  }

  if (step === total) {
    return (
      <PublicShell progress={progress} foot={brand.name}>
        <div className="mpub-text">
          <p className="mpub-note">Последний шаг</p>
          <h2 ref={heading} tabIndex={-1}>
            Куда отправить ответ?
          </h2>
        </div>
        <Bonus text={quiz.bonusText} />
        <form onSubmit={(e) => void submit(e)} noValidate className="mpub-text">
          <div hidden>
            <input
              name="website"
              tabIndex={-1}
              autoComplete="off"
              aria-label="Не заполняйте это поле"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
            />
          </div>
          <div className="mpub-field">
            <label htmlFor="quiz-name">Ваше имя</label>
            <input
              id="quiz-name"
              autoComplete="name"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="mpub-field">
            <label htmlFor="quiz-contact">Телефон, WhatsApp или @telegram</label>
            <input
              id="quiz-contact"
              autoComplete="tel"
              autoCapitalize="none"
              maxLength={120}
              placeholder="+7 777 123 45 67"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
            />
          </div>
          {error && (
            <p className="mpub-error" role="alert">
              {error}
            </p>
          )}
          <div className="mpub-actions mt-2">
            {back}
            <button type="submit" className="mpub-btn" disabled={submitting}>
              {submitting ? "Отправляем…" : quiz.ctaLabel}
            </button>
          </div>
          <p className="mpub-note">Нажимая кнопку, вы разрешаете связаться с вами по этой заявке.</p>
        </form>
      </PublicShell>
    );
  }

  const phone = sanitizePhoneDigits(quiz.whatsappPhone);
  const hello = `Здравствуйте! Это ${name.trim()}, пишу после квиза «${quiz.title}».`;
  return (
    <PublicShell narrow foot={brand.name}>
      <span className="mpub-icon">
        <Check size={28} aria-hidden="true" />
      </span>
      <div className="mpub-text">
        <h2 ref={heading} tabIndex={-1}>
          {quiz.thankYouTitle}
        </h2>
        <p>{quiz.thankYouBody}</p>
      </div>
      {phone && (
        <a
          className="mpub-btn"
          href={`https://wa.me/${phone}?text=${encodeURIComponent(hello)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Написать в WhatsApp
        </a>
      )}
    </PublicShell>
  );
}

function Bonus({ text }: { text: string }) {
  return (
    <div className="mpub-bonus">
      <Gift size={20} aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}
