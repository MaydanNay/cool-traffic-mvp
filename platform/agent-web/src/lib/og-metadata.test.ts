import { describe, expect, it } from "vitest";
import { buildOgMetadata, resolveOgImageForHost, resolveRequestOrigin } from "@/lib/og-metadata";

function makeHeaders(map: Record<string, string>) {
  return {
    get(name: string) {
      return map[name.toLowerCase()] ?? null;
    },
  };
}

describe("og-metadata", () => {
  it("выбирает og-cover.png для maydi.net с размерами 1200×630 и summary_large_image", () => {
    const meta = buildOgMetadata({
      headers: makeHeaders({ host: "maydi.net", "x-forwarded-proto": "https" }),
      title: "maydi — Каталог решений",
      description: "Готовые AI-сервисы",
      pathname: "/catalog",
    });

    expect(meta.metadataBase?.toString()).toBe("https://maydi.net/");
    expect(meta.openGraph?.url).toBe("https://maydi.net/catalog");
    expect(meta.openGraph?.siteName).toBe("maydi");
    expect(meta.openGraph?.images).toEqual([
      {
        url: "https://maydi.net/og-cover.png",
        width: 1200,
        height: 630,
        alt: "maydi — Платформа AI-автоматизации продаж и маркетинга",
        type: "image/png",
      },
    ]);
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      title: "maydi — Каталог решений",
      description: "Готовые AI-сервисы",
      images: ["https://maydi.net/og-cover.png"],
    });
  });

  it("выбирает og-target.png для target.maydi.net", () => {
    const img = resolveOgImageForHost("target.maydi.net");
    expect(img.path).toBe("/og-target.png");
    expect(img.siteName).toBe("maydi Target");

    const meta = buildOgMetadata({
      headers: makeHeaders({ "x-forwarded-host": "target.maydi.net" }),
      pathname: "/ads",
    });
    expect(meta.openGraph?.images).toEqual([
      expect.objectContaining({
        url: "https://target.maydi.net/og-target.png",
        width: 1200,
        height: 630,
      }),
    ]);
  });

  it("выбирает og-aipro.png для agent.ai-pro-school.kz", () => {
    const img = resolveOgImageForHost("agent.ai-pro-school.kz");
    expect(img.path).toBe("/og-aipro.png");
    expect(img.siteName).toBe("AI Pro School");

    const meta = buildOgMetadata({
      headers: makeHeaders({ host: "agent.ai-pro-school.kz" }),
    });
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      images: ["https://agent.ai-pro-school.kz/og-aipro.png"],
    });
  });

  it("защищается от Host Header Injection и чужих хостов, откатываясь к https://maydi.net", () => {
    const bad = resolveRequestOrigin(
      makeHeaders({ host: "evil.com/foo?bar=1", "x-forwarded-proto": "http" })
    );
    expect(bad.origin).toBe("https://maydi.net");
    expect(bad.host).toBe("maydi.net");

    const foreign = resolveRequestOrigin(
      makeHeaders({ host: "evil.com", "x-forwarded-proto": "https" })
    );
    expect(foreign.origin).toBe("https://maydi.net");
    expect(foreign.host).toBe("maydi.net");

    const local = resolveRequestOrigin(
      makeHeaders({ host: "localhost:3003", "x-forwarded-proto": "http" })
    );
    expect(local.origin).toBe("http://localhost:3003");
  });
});
