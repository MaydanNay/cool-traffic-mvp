import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ upsert: vi.fn(), findUniqueOrThrow: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { agentSettings: mocks } }));
vi.mock("@/lib/meta-channel-creds", () => ({ applyMetaCredsFromSettings: vi.fn() }));

import { getOrCreateAgentSettings } from "@/lib/agent-settings";

describe("getOrCreateAgentSettings", () => {
  beforeEach(() => vi.resetAllMocks());

  it("берёт строку, которую успел создать соседний запрос", async () => {
    mocks.upsert.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    mocks.findUniqueOrThrow.mockResolvedValue({ id: "default" });
    await expect(getOrCreateAgentSettings()).resolves.toEqual({ id: "default" });
  });

  it("другие ошибки базы не прячет", async () => {
    mocks.upsert.mockRejectedValue(new Error("нет связи с базой"));
    await expect(getOrCreateAgentSettings()).rejects.toThrow("нет связи с базой");
    expect(mocks.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});
