import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DELETE as DELETE_CONVS,
  GET as GET_CONVS,
  PATCH as PATCH_CONVS,
} from "@/app/api/admin/conversations/route";
import * as agentClient from "@/lib/agent-client";
import * as consoleAuth from "@/lib/console-auth";
import { prisma } from "@/lib/prisma";

describe("Фильтры и массовые действия в /api/admin/conversations", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(agentClient, "clearAgentConversationMemory").mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET пробрасывает фильтры mode=HUMAN, channel=instagram и waiting=1", async () => {
    vi.spyOn(consoleAuth, "authorizeConsole").mockResolvedValue({
      ok: true,
      actor: { workspaceId: "ws_test", role: "manager", actorId: "m1" },
    });
    const findManySpy = vi
      .spyOn(prisma.agentConversation, "findMany")
      .mockResolvedValue([] as never);

    const res = await GET_CONVS(
      new Request(
        "http://localhost/api/admin/conversations?mode=HUMAN&channel=instagram&waiting=1&q=anna"
      )
    );
    expect(res.status).toBe(200);
    expect(findManySpy).toHaveBeenCalledTimes(1);
    const callArg = findManySpy.mock.calls[0]?.[0];
    expect(callArg?.where?.workspaceId).toBe("ws_test");
    expect(callArg?.where?.channel).toBe("instagram");
    expect(callArg?.where?.lastMessageDirection).toBe("CLIENT");
    expect(Array.isArray(callArg?.where?.AND)).toBe(true);
    expect((callArg?.where?.AND as unknown[]).length).toBe(2);
  });

  it("GET поддерживает mode=AGENT", async () => {
    vi.spyOn(consoleAuth, "authorizeConsole").mockResolvedValue({
      ok: true,
      actor: { workspaceId: "ws_test", role: "viewer", actorId: "v1" },
    });
    const findManySpy = vi
      .spyOn(prisma.agentConversation, "findMany")
      .mockResolvedValue([] as never);

    const res = await GET_CONVS(
      new Request("http://localhost/api/admin/conversations?mode=AGENT")
    );
    expect(res.status).toBe(200);
    const callArg = findManySpy.mock.calls[0]?.[0];
    expect(Array.isArray(callArg?.where?.AND)).toBe(true);
    expect((callArg?.where?.AND as unknown[]).length).toBe(1);
  });

  it("PATCH enable_all_ai запрещён для manager и viewer", async () => {
    vi.spyOn(consoleAuth, "authorizeConsole").mockResolvedValue({
      ok: true,
      actor: { workspaceId: "ws_test", role: "manager", actorId: "m1" },
    });
    const resManager = await PATCH_CONVS(
      new Request("http://localhost/api/admin/conversations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enable_all_ai" }),
      })
    );
    expect(resManager.status).toBe(403);

    vi.spyOn(consoleAuth, "authorizeConsole").mockResolvedValue({
      ok: false,
      status: 403,
      error: "У вас доступ только для просмотра",
    });
    const resViewer = await PATCH_CONVS(
      new Request("http://localhost/api/admin/conversations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enable_all_ai" }),
      })
    );
    expect(resViewer.status).toBe(403);
  });

  it("PATCH enable_all_ai включает AI только в рамках workspaceId и чистит память", async () => {
    vi.spyOn(consoleAuth, "authorizeConsole").mockResolvedValue({
      ok: true,
      actor: { workspaceId: "ws_a", role: "admin", actorId: "a1" },
    });
    const findManySpy = vi.spyOn(prisma.agentConversation, "findMany").mockResolvedValue([
      { id: "c1", channel: "instagram", externalUserId: "ig1" },
      { id: "c2", channel: "whatsapp", externalUserId: "wa2" },
    ] as never);
    const updateManySpy = vi
      .spyOn(prisma.agentConversation, "updateMany")
      .mockResolvedValue({ count: 2 } as never);
    const clearSpy = vi.spyOn(agentClient, "clearAgentConversationMemory");

    const res = await PATCH_CONVS(
      new Request("http://localhost/api/admin/conversations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enable_all_ai" }),
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, updated: 2 });
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws_a",
          mode: "HUMAN",
          readOnly: false,
        }),
      })
    );
    expect(updateManySpy).toHaveBeenCalledWith({
      where: { id: { in: ["c1", "c2"] }, workspaceId: "ws_a" },
      data: { mode: "AGENT", humanUntil: null },
    });
    expect(clearSpy).toHaveBeenCalledTimes(2);
  });

  it("DELETE запрещён для manager и удаляет только нетестовые диалоги своего workspaceId для admin", async () => {
    vi.spyOn(consoleAuth, "authorizeConsole").mockResolvedValue({
      ok: true,
      actor: { workspaceId: "ws_a", role: "manager", actorId: "m1" },
    });
    const resForbidden = await DELETE_CONVS(
      new Request("http://localhost/api/admin/conversations", { method: "DELETE" })
    );
    expect(resForbidden.status).toBe(403);

    vi.spyOn(consoleAuth, "authorizeConsole").mockResolvedValue({
      ok: true,
      actor: { workspaceId: "ws_a", role: "admin", actorId: "a1" },
    });
    vi.spyOn(prisma.agentConversation, "findMany").mockResolvedValue([
      { id: "c1", channel: "instagram", externalUserId: "ig1" },
    ] as never);
    const deleteManySpy = vi
      .spyOn(prisma.agentConversation, "deleteMany")
      .mockResolvedValue({ count: 1 } as never);
    const clearSpy = vi.spyOn(agentClient, "clearAgentConversationMemory");

    const resOk = await DELETE_CONVS(
      new Request("http://localhost/api/admin/conversations", { method: "DELETE" })
    );
    expect(resOk.status).toBe(200);
    expect(await resOk.json()).toEqual({ ok: true, deleted: 1 });
    expect(deleteManySpy).toHaveBeenCalledWith({
      where: { workspaceId: "ws_a", channel: { not: "test" } },
    });
    expect(clearSpy).toHaveBeenCalledWith({ userId: "ig1", channel: "instagram" });
  });
});
