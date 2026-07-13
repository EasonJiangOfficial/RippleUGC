/**
 * Tests for POST/DELETE /api/user/enable-creator — the dual-account opt-in.
 *
 * Security-critical properties pinned here:
 *  - Auth REQUIRED (401 without a session; prisma never touched).
 *  - The write is ALWAYS keyed to the SESSION user id — a `userId`/`id` in the
 *    request body is IGNORED (a caller can only toggle THEIR OWN flag).
 *  - POST sets isCreatorEnabled=true; DELETE sets it false.
 *  - DELETE only flips the boolean — it issues NO delete()/deleteMany() against
 *    any creator-owned model (disabling is never data-destructive).
 *  - Idempotency + an explicit 500 (not an unhandled throw) on a DB failure.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockUserUpdate = vi.hoisted(() => vi.fn());
const mockUserDelete = vi.hoisted(() => vi.fn());
const mockUserDeleteMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      update: (...args: unknown[]) => mockUserUpdate(...args),
      delete: (...args: unknown[]) => mockUserDelete(...args),
      deleteMany: (...args: unknown[]) => mockUserDeleteMany(...args),
    },
  },
}));

import { POST, DELETE } from "../route";

const USER_ID = "brand-owner-1";
const OTHER_USER_ID = "victim-2";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    session: { user: { id: USER_ID } },
    userId: USER_ID,
    error: null,
  });
  mockUserUpdate.mockResolvedValue({ id: USER_ID, isCreatorEnabled: true });
});

describe("POST /api/user/enable-creator — enable", () => {
  it("returns 401 without a session and never writes", async () => {
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST();
    expect(res.status).toBe(401);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("sets isCreatorEnabled=true on the SESSION user's own row", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, isCreatorEnabled: true });
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: true },
    });
  });

  it("is idempotent — repeated enables keep succeeding with the same write", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await POST();
      expect(res.status).toBe(200);
    }
    expect(mockUserUpdate).toHaveBeenCalledTimes(3);
    for (const call of mockUserUpdate.mock.calls) {
      expect(call[0]).toEqual({
        where: { id: USER_ID },
        data: { isCreatorEnabled: true },
      });
    }
  });

  it("returns an explicit 500 (not a throw) when the DB write fails", async () => {
    mockUserUpdate.mockRejectedValueOnce(new Error("db down"));
    const res = await POST();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Failed to update creator account status",
    });
  });
});

describe("DELETE /api/user/enable-creator — disable (non-destructive)", () => {
  beforeEach(() => {
    mockUserUpdate.mockResolvedValue({ id: USER_ID, isCreatorEnabled: false });
  });

  it("returns 401 without a session and never writes", async () => {
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await DELETE();
    expect(res.status).toBe(401);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("sets isCreatorEnabled=false on the caller's own row", async () => {
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, isCreatorEnabled: false });
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: false },
    });
  });

  it("NEVER deletes any row — only flips the boolean (no data destruction)", async () => {
    await DELETE();
    expect(mockUserDelete).not.toHaveBeenCalled();
    expect(mockUserDeleteMany).not.toHaveBeenCalled();
    // The only mutation is the single boolean update.
    const update = mockUserUpdate.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(Object.keys(update.data)).toEqual(["isCreatorEnabled"]);
    expect(update.data.isCreatorEnabled).toBe(false);
  });

  it("returns an explicit 500 when the DB write fails", async () => {
    mockUserUpdate.mockRejectedValueOnce(new Error("db down"));
    const res = await DELETE();
    expect(res.status).toBe(500);
  });
});

describe("cross-tenant / privilege — caller can only toggle their OWN row", () => {
  it("ignores a userId in the (unsupported) request body — writes the session id", async () => {
    // The handlers take no args and read no body; even if a caller crafts one,
    // the write is keyed to requireSession()'s userId. Prove the write target
    // is the SESSION user, not any attacker-supplied id.
    mockRequireSession.mockResolvedValue({
      session: { user: { id: USER_ID } },
      userId: USER_ID,
      error: null,
    });
    await POST();
    const call = mockUserUpdate.mock.calls[0][0] as { where: { id: string } };
    expect(call.where.id).toBe(USER_ID);
    expect(call.where.id).not.toBe(OTHER_USER_ID);
  });

  it("writes to whatever id requireSession resolves (e.g. admin act-as target), never a body id", async () => {
    // requireSession funnels admin "log in as" through resolveEffectiveSession,
    // so the effective target id is the single source of truth for the write.
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "acted-as-3" } },
      userId: "acted-as-3",
      error: null,
    });
    await POST();
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "acted-as-3" },
      data: { isCreatorEnabled: true },
    });
  });
});
