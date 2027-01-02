import type { CSSProperties, ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import Script from "next/script";
import BrandProvider from "@/components/BrandProvider";
import TelegramWebAppBootstrap from "@/components/TelegramWebAppBootstrap";
import ThemeBootstrap from "@/components/ThemeBootstrap";
import { resolveBrandForHost } from "@/lib/brand";
import { buildOgMetadata } from "@/lib/og-metadata";
import { UI_THEME_COOKIE, parseUiTheme } from "@/lib/ui-theme";
import "./globals.css";
import "./themes.css";

const plexSans = IBM_Plex_Sans({
  subsets: ["latin", "cyrillic"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-plex-sans",
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  subsets: ["latin", "cyrillic"],
  weight: ["400", "500"],
  variable: "--font-plex-mono",
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  return buildOgMetadata({ headers: await headers() });
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const h = await headers(); // бренд берём из настроек сервера или Host при запросе, а не при сборке
  const brand = resolveBrandForHost(h.get("x-forwarded-host") || h.get("host"));
  const theme = parseUiTheme((await cookies()).get(UI_THEME_COOKIE)?.value);
  const fontVars = {
    "--font-sans": "var(--font-plex-sans), 'Segoe UI', sans-serif",
    "--font-mono": "var(--font-plex-mono), Menlo, monospace",
  } as CSSProperties;

  return (
    <html
      lang="ru"
      data-theme={theme}
      data-accent={brand.accent}
      className={`scrollbar-none h-full overflow-hidden ${plexSans.variable} ${plexMono.variable}`}
    >
      <body
        className="scrollbar-none flex h-full min-h-0 flex-col overflow-hidden bg-[var(--tg-bg)] text-[var(--tg-text)]"
        style={fontVars}
      >
        <Script src="https://telegram.org/js/telegram-web-app.js" strategy="beforeInteractive" />
        <TelegramWebAppBootstrap />
        <ThemeBootstrap />
        <BrandProvider brand={brand}>{children}</BrandProvider>
      </body>
    </html>
  );
}
