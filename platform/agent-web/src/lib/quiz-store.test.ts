import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_QUIZZES } from "@/lib/quiz-funnel";

const mocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock("@/lib/workspace-modules", () => ({
  DEFAULT_WORKSPACE_ID: "default",
  normalizeWorkspaceId: (id?: string | null) => id || "default",
  getWorkspaceModuleConfig: mocks.get,
  setWorkspaceModuleEnabled: mocks.set,
}));

import { saveWorkspaceQuiz } from "@/lib/quiz-store";

const quiz = (slug: string) => ({ ...BUILT_IN_QUIZZES[0], slug });

describe("saveWorkspaceQuiz", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.get.mockResolvedValue({ quizzes: [quiz("okna")] });
  });

  it("новый или переименованный квиз не заменяет чужой", async () => {
    for (const [slug, previous] of [
      ["okna", null],
      ["okna", "dveri"],
      [BUILT_IN_QUIZZES[1].slug, null],
    ] as const) {
      expect(await saveWorkspaceQuiz("w", quiz(slug), "a", previous)).toMatchObject({
        ok: false,
        status: 409,
      });
    }
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("правка своего квиза и новый адрес сохраняются", async () => {
    expect(await saveWorkspaceQuiz("w", quiz("okna"), "a", "okna")).toMatchObject({ ok: true });
    expect(await saveWorkspaceQuiz("w", quiz("okna-2"), "a", "okna")).toMatchObject({ ok: true });
    expect(mocks.set.mock.calls[1][0].config.quizzes).toHaveLength(2);
  });
});
