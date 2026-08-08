/**
 * GET /api/discord/auto-edit-gate.
 *
 * The property under test is the one that makes this usable from a composer:
 * a BLOCKED answer is still a 200 with a body. A 4xx/5xx would make
 * `fetch().then(r => r.json())` throw and render nothing — the silent no-op
 * this feature exists to prevent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const requireSession = vi.fn();
vi.mock("@/lib/session", () => ({ requireSession: () => requireSession() }));

const assertAutoEditingAllowed = vi.fn();
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: (...a: unknown[]) => assertAutoEditingAllowed(...a),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  requireSession.mockResolvedValue({ userId: "user-1", session: {}, error: null });
});

describe("GET /api/discord/auto-edit-gate", () => {
  it("returns the gate payload for an allowed creator", async () => {
    assertAutoEditingAllowed.mockResolvedValue({
      allowed: true,
      reason: "member",
      message: "You're in the Ripple Discord — auto-editing is available.",
      joinUrl: "https://discord.gg/x",
      actionLabel: "Open Discord",
      userActionable: false,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).allowed).toBe(true);
  });

  it("returns 200 — NOT 403 — when the gate is CLOSED", async () => {
    assertAutoEditingAllowed.mockResolvedValue({
      allowed: false,
      reason: "not_in_guild",
      message: "Join the server…",
      joinUrl: "https://discord.gg/x",
      actionLabel: "Join the Discord",
      userActionable: true,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.allowed).toBe(false);
    expect(body.joinUrl).toBe("https://discord.gg/x");
    expect(body.message.length).toBeGreaterThan(0);
  });

  it("returns 200 with an honest message when DISCORD IS UNREACHABLE", async () => {
    // Explicitly NOT a raw 500: the creator gets a sentence, not an error page.
    assertAutoEditingAllowed.mockResolvedValue({
      allowed: false,
      reason: "unreachable",
      message: "We couldn't reach Discord…",
      joinUrl: "https://discord.gg/x",
      actionLabel: "Join the Discord",
      userActionable: false,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).reason).toBe("unreachable");
  });

  it("never caches the per-user answer at the HTTP layer", async () => {
    assertAutoEditingAllowed.mockResolvedValue({ allowed: true, reason: "member" });
    const res = await GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("requires a session", async () => {
    requireSession.mockResolvedValue({
      userId: null,
      session: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(assertAutoEditingAllowed).not.toHaveBeenCalled();
  });

  it("checks the SESSION user, never a client-supplied id", async () => {
    assertAutoEditingAllowed.mockResolvedValue({ allowed: true, reason: "member" });
    await GET();
    expect(assertAutoEditingAllowed).toHaveBeenCalledWith("user-1");
  });
});
