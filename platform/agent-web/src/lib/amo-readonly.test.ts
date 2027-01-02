import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isAmoReadonlyConversation } from "./amo-readonly";

describe("amoCRM console write guard", () => {
  it("treats amocrm channel and readOnly flag as view-only", () => {
    expect(isAmoReadonlyConversation({ channel: "amocrm" })).toBe(true);
    expect(isAmoReadonlyConversation({ channel: "telegram", readOnly: true })).toBe(true);
    expect(isAmoReadonlyConversation({ channel: "telegram", readOnly: false })).toBe(false);
  });

  it("reply, mode, and test-message routes return 409 for amoCRM", () => {
    const root = path.join(__dirname, "..", "app", "api", "admin", "conversations", "[id]");
    const reply = readFileSync(path.join(root, "reply", "route.ts"), "utf8");
    const mode = readFileSync(path.join(root, "route.ts"), "utf8");
    const testMessage = readFileSync(path.join(root, "test-message", "route.ts"), "utf8");
    for (const src of [reply, mode, testMessage]) {
      expect(src).toContain("isAmoReadonlyConversation");
      expect(src).toContain("409");
    }
  });
});
