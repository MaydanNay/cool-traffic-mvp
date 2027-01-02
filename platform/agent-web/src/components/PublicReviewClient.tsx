"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, Star } from "lucide-react";
import PublicShell from "@/components/public/PublicShell";
import { NO_CONNECTION } from "@/lib/admin-request";

type PlatformLink = { key: "2gis" | "google" | "yandex"; label: string; url: string };
type InitialReview = {
  brandName: string;
  welcomeQuestion: string;
  positiveMinRating: number;
  clientName: string | null;
  branchName: string | null;
  status: string;
  rating: number | null;
  platforms: PlatformLink[];
};

export default function PublicReviewClient({ token, initial }: { token: string; initial: InitialReview }) {
  const [status, setStatus] = useState(initial.status);
  const [rating, setRating] = useState(initial.rating ?? 0);
  const [hover, setHover] = useState(0);
  const [feedback, setFeedback] = useState("");
  const [platforms, setPlatforms] = useState(initial.platforms);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const url = `/api/public/review/${encodeURIComponent(token)}`;
  const low = rating > 0 && rating < initial.positiveMinRating;
  const done = status !== "pending";

  useEffect(() => {
    if (!done) return;
    heading.current?.closest("main")?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [done]);

  async function send(body: { rating: number; feedbackText?: string }) {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => null);
      if (!res) {
        setError(NO_CONNECTION);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        status?: string;
        platforms?: PlatformLink[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "Не удалось отправить. Попробуйте ещё раз.");
        return;
      }
      setPlatforms(data.platforms ?? []);
      setStatus(data.status || "positive");
    } finally {
      setSubmitting(false);
    }
  }

  function pick(star: number) {
    setRating(star);
    setError(null);
    if (star >= initial.positiveMinRating) void send({ rating: star });
  }

  function opened(key: PlatformLink["key"]) {
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirectedTo: key }),
      keepalive: true,
    }).catch(() => {});
  }

  const place = [initial.brandName, initial.branchName].filter(Boolean).join(", ");

  if (done) {
    const good = status === "positive";
    return (
      <PublicShell narrow>
        <p className="mpub-note">{place}</p>
        <span className="mpub-icon">
          <Check size={28} aria-hidden="true" />
        </span>
        <div className="mpub-text">
          <h1 ref={heading} tabIndex={-1}>
            {good ? "Спасибо за оценку!" : "Спасибо, что рассказали"}
          </h1>
          {!good && <p>Отзыв передан руководителю.</p>}
          {platforms.length > 0 && (
            <p>
              {good
                ? "Поделитесь впечатлением, это поможет другим выбрать."
                : "Вы также можете оставить отзыв на картах."}
            </p>
          )}
        </div>
        {platforms.length > 0 && (
          <div className="mpub-links">
            {platforms.map((p) => (
              <a
                key={p.key}
                className={`mpub-btn ${good ? "" : "mpub-btn--quiet"}`}
                href={p.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => opened(p.key)}
              >
                {p.label} <ExternalLink size={17} aria-hidden="true" />
              </a>
            ))}
          </div>
        )}
      </PublicShell>
    );
  }

  return (
    <PublicShell narrow>
      <div className="mpub-text">
        <p className="mpub-note">{place}</p>
        {initial.clientName && <p>Здравствуйте, {initial.clientName}!</p>}
        <h1 id="review-question">{initial.welcomeQuestion}</h1>
      </div>
      <div
        className="mpub-stars"
        role="group"
        aria-labelledby="review-question"
        onMouseLeave={() => setHover(0)}
      >
        {[1, 2, 3, 4, 5].map((star) => (
          <button
            key={star}
            type="button"
            disabled={submitting}
            aria-label={`Оценка ${star} из 5`}
            aria-pressed={rating === star}
            data-on={(hover || rating) >= star}
            onPointerEnter={(e) => e.pointerType === "mouse" && setHover(star)}
            onClick={() => pick(star)}
          >
            <Star aria-hidden="true" />
          </button>
        ))}
      </div>
      {low && (
        <form
          className="mpub-text"
          onSubmit={(e) => {
            e.preventDefault();
            if (!submitting) void send({ rating, feedbackText: feedback.trim() });
          }}
        >
          <div className="mpub-field">
            <label htmlFor="review-text">Что пошло не так? Прочитает руководитель.</label>
            <textarea
              id="review-text"
              rows={4}
              maxLength={2000}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </div>
          <button type="submit" className="mpub-btn" disabled={submitting}>
            {submitting ? "Отправляем…" : "Отправить"}
          </button>
        </form>
      )}
      {error && (
        <p className="mpub-error" role="alert">
          {error}
        </p>
      )}
      {!low && <p className="mpub-note">{submitting ? "Сохраняем…" : "Нажмите на звезду"}</p>}
    </PublicShell>
  );
}
