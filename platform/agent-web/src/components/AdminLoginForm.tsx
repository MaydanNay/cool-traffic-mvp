"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { MAYDI_BRAND, type BrandConfig } from "@/lib/brand";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import BrandLogo from "@/components/BrandLogo";

const NO_CONNECTION = "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";

/** fetch при обрыве связи бросает TypeError с английским текстом браузера. */
function errorText(err: unknown, fallback: string): string {
  if (err instanceof TypeError) return NO_CONNECTION;
  return err instanceof Error ? err.message : fallback;
}

/** Форма входа в кабинет: email и пароль, а в Telegram Mini App вход автоматический. */
export default function AdminLoginForm({ brand = MAYDI_BRAND }: { brand?: BrandConfig } = {}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tgTrying, setTgTrying] = useState(false);

  // target.maydi.net — кабинет рекламы, сразу открываем его
  const postLoginPath = brand.monochrome && brand.key !== "client" ? "/ads" : "/";

  useEffect(() => {
    let cancelled = false;

    async function tryTelegramLogin() {
      const initData = window.Telegram?.WebApp?.initData ?? "";
      if (!initData) return;

      setTgTrying(true);
      try {
        try {
          window.Telegram?.WebApp?.ready();
          window.Telegram?.WebApp?.expand();
        } catch {
          /* Ошибки окружения Telegram не блокируют авторизацию */
        }

        const res = await fetch("/api/admin/telegram-login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Telegram-Init-Data": initData,
          },
          credentials: "same-origin",
          body: JSON.stringify({ initData }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Не удалось войти через Telegram");
        }
        if (cancelled) return;
        router.replace(postLoginPath);
        router.refresh();
        return;
      } catch (err) {
        if (!cancelled) {
          setError(errorText(err, "Не удалось войти через Telegram"));
          setTgTrying(false);
        }
      }
    }

    void tryTelegramLogin();
    return () => {
      cancelled = true;
    };
  }, [router, postLoginPath]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Не удалось войти");
      }
      router.replace(postLoginPath);
      router.refresh();
    } catch (err) {
      // При успехе кнопка остаётся занятой, пока открывается кабинет
      setError(errorText(err, "Не удалось войти"));
      setLoading(false);
    }
  }

  if (tgTrying) {
    return (
      <main className="mhub-center">
        <p className="mhub-login mhub-wait" role="status">
          <LoaderCircle className="mads-spin" size={18} aria-hidden="true" /> Вход через Telegram…
        </p>
      </main>
    );
  }

  return (
    <main className="mhub-center">
      <div className="mhub-login">
        <div className="mcat-logo">
          <BrandLogo brand={brand} />
        </div>
        <h1>Вход в кабинет</h1>
        {error && <AdsNote tone="error">{error}</AdsNote>}

        <form method="post" onSubmit={onSubmit}>
          <div>
            <label className="mcat-label" htmlFor="login-email">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="username"
              placeholder={brand.emailPlaceholder}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mcat-input"
            />
          </div>
          <div>
            <label className="mcat-label" htmlFor="login-password">
              Пароль
            </label>
            <div className="mhub-password">
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                required
                autoComplete="current-password"
                placeholder="Введите пароль"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mcat-input"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
                title={showPassword ? "Скрыть пароль" : "Показать пароль"}
              >
                {showPassword ? (
                  <EyeOff size={18} aria-hidden="true" />
                ) : (
                  <Eye size={18} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
          <button type="submit" disabled={loading} className="mcat-btn mcat-btn--primary mcat-btn--block">
            {loading ? (
              <>
                <LoaderCircle className="mads-spin" size={18} aria-hidden="true" /> Вход…
              </>
            ) : (
              "Войти"
            )}
          </button>
        </form>
      </div>
      <p className="mhub-foot">{brand.footerText}</p>
    </main>
  );
}
