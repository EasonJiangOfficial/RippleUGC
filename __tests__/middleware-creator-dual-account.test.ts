/**
 * Middleware — dual-account creator opt-in (`token.isCreatorEnabled`).
 *
 * The flag ADDS the creator surfaces on top of an account's existing access; it
 * never removes anything. These tests pin, exhaustively and adversarially:
 *
 *   1. WALL REGRESSION — a role=BRAND owner WITHOUT the flag is still ejected
 *      from EVERY creator route prefix (the load-bearing middleware.ts eject).
 *   2. BRAND + flag → passes every creator prefix (the new behavior).
 *   3. EDITOR/HEAD_EDITOR + VA confinement: without the flag they stay confined
 *      to /editor|/va; WITH the flag they reach creator PAGES *and* the
 *      ALLOWLISTED creator DATA APIs (round 2 — CREATOR_API_PREFIXES) *and* keep
 *      their own workspace. The allowlist matrix pins: flagged ⇒ pass every
 *      listed prefix but STILL 403 on brand/admin/VA-management + any unlisted
 *      /api/*; unflagged ⇒ byte-identical 403 on all of it. (Round 1's
 *      KNOWN-LIMITATION tests — flagged editor/VA 403 on /api/campaigns — are
 *      REPLACED by this stronger matrix; the new spec passes allowlisted
 *      prefixes.)
 *   4. MANAGER team members (role=CREATOR, no editor/VA confinement) reach
 *      creator pages AND creator APIs untouched by the allowlist — the gates
 *      never applied to them (with or without the flag).
 *   5. Impersonation-cookie and admin paths are unchanged (regression).
 *
 * Mirrors the harness in __tests__/middleware-creator-auth.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";
import { CREATOR_API_PREFIXES } from "@/lib/creator/api-prefixes";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

/** Every creator PAGE prefix guarded by the wall (mirrors CREATOR_ROUTE_PREFIXES). */
const CREATOR_PAGE_PREFIXES = [
  "/dashboard",
  "/accounts",
  "/campaigns",
  "/engagement",
  "/finances",
  "/posts",
  "/settings",
  "/tools",
  "/video-feedback",
];

function reqFor(path: string, cookie?: string): NextRequest {
  const headers = cookie ? { cookie } : undefined;
  return new NextRequest(new Request(`https://app.test${path}`, { headers }));
}

const EDITOR_TOKEN_BASE = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};
const VA_TOKEN_BASE = {
  role: "CREATOR",
  teamMemberships: [{ role: "VA", orgType: "BRAND" }],
};
const MANAGER_TOKEN_BASE = {
  role: "CREATOR",
  teamMemberships: [{ role: "MANAGER", orgType: "BRAND" }],
};

// The full allowlist (every prefix) plus a couple of deep child paths — a
// flagged editor/VA must pass ALL of these, an unflagged one must 403 on ALL.
const ALLOWLISTED_API_SAMPLE = [
  ...CREATOR_API_PREFIXES,
  "/api/campaigns/abc123",
  "/api/posts/xyz/insights",
  "/api/user/plan",
];
// Must STILL 403 for a flagged editor/VA — unlisted, brand/admin, VA-management,
// and the deliberately-excluded creator-adjacent trees.
const DENIED_API_SAMPLE = [
  "/api/brand/team",
  "/api/admin/impersonate/status",
  "/api/ultra/va-invites", // VA management — explicitly out of scope
  "/api/community/member/todos", // excluded whole tree (mixed self/org scoping)
  "/api/stripe/portal", // money surface stays behind the staff wall
  "/api/foobar", // any unlisted /api/*
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("dual-account wall — role=BRAND owner", () => {
  it("WITHOUT the flag, still ejects from EVERY creator route prefix (regression)", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    for (const prefix of CREATOR_PAGE_PREFIXES) {
      const res = await middleware(reqFor(prefix));
      expect(res.status, `${prefix} should eject`).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
    }
  });

  it("WITHOUT the flag, ejects from a nested creator path too", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(reqFor("/campaigns/abc123"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("WITH isCreatorEnabled=true, passes EVERY creator route prefix", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    for (const prefix of CREATOR_PAGE_PREFIXES) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix} should pass`).toBeNull();
      expect(res.status, `${prefix} should pass`).toBe(200);
    }
  });

  it("WITH the flag, still passes a nested creator path", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    const res = await middleware(reqFor("/campaigns/abc123"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("treats a non-true flag value as locked (still ejected)", async () => {
    // Malformed/legacy claim shapes must fail closed — only strict `true` opens.
    for (const bad of [false, undefined, "true", 1, null]) {
      mockGetToken.mockResolvedValue({ role: "BRAND", isCreatorEnabled: bad });
      const res = await middleware(reqFor("/dashboard"));
      expect(res.status, `flag=${String(bad)} must stay locked`).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
    }
  });

  it("still exempts the flagless BRAND owner while impersonating (regression)", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(
      reqFor("/dashboard", `${IMPERSONATION_COOKIE}=signed.jwt.token`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("does NOT eject a plain creator (no flag needed) — regression", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(reqFor("/dashboard"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });
});

describe("dual-account confinement — EDITOR / HEAD_EDITOR", () => {
  it("WITHOUT the flag, an editor is still bounced off a creator page to /editor", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    const res = await middleware(reqFor("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/editor");
  });

  it("WITH the flag, an editor reaches creator PAGES", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const prefix of ["/dashboard", "/posts", "/campaigns"]) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix}`).toBeNull();
      expect(res.status, `${prefix}`).toBe(200);
    }
  });

  it("WITH the flag, an editor STILL reaches /editor (nothing removed)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    const page = await middleware(reqFor("/editor"));
    expect(page.headers.get("location")).toBeNull();
    expect(page.status).toBe(200);
    const api = await middleware(reqFor("/api/editor/students"));
    expect(api.status).toBe(200);
  });

  it("HEAD_EDITOR with the flag reaches creator pages too", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [{ role: "HEAD_EDITOR", orgType: "BRAND" }],
    });
    const res = await middleware(reqFor("/dashboard"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  // ── Round-2 allowlist matrix (REPLACES the round-1 KNOWN-LIMITATION test) ──
  it("NEW: a flagged editor PASSES every allowlisted creator DATA API", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of ALLOWLISTED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} should pass`).toBe(200);
    }
  });

  it("NEW: a flagged editor is STILL 403'd on unlisted / brand / admin / VA-management APIs", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of DENIED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must stay 403`).toBe(403);
    }
  });

  it("REGRESSION: an UNFLAGGED editor is 403'd on the SAME creator APIs (byte-identical to today)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    for (const path of ALLOWLISTED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must 403 without the flag`).toBe(403);
    }
  });

  it("still keeps a flagged editor OUT of the VA workspace APIs (cross-staff confinement)", async () => {
    // /api/va is NOT allowlisted and NOT the editor's own surface — the flag
    // opens the creator surface, never another staff role's.
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor("/api/va/today"));
    expect(res.status).toBe(403);
  });
});

describe("dual-account confinement — VA", () => {
  it("WITHOUT the flag, a VA is still bounced off a creator page to /va", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN_BASE);
    const res = await middleware(reqFor("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/va");
  });

  it("WITH the flag, a VA reaches creator PAGES", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const prefix of ["/dashboard", "/posts", "/finances"]) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix}`).toBeNull();
      expect(res.status, `${prefix}`).toBe(200);
    }
  });

  it("WITH the flag, a VA STILL reaches /va (nothing removed)", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    const page = await middleware(reqFor("/va"));
    expect(page.headers.get("location")).toBeNull();
    expect(page.status).toBe(200);
    const api = await middleware(reqFor("/api/va/today"));
    expect(api.status).toBe(200);
  });

  // ── Round-2 allowlist matrix (REPLACES the round-1 KNOWN-LIMITATION test) ──
  it("NEW: a flagged VA PASSES every allowlisted creator DATA API", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of ALLOWLISTED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} should pass`).toBe(200);
    }
  });

  it("NEW: a flagged VA is STILL 403'd on unlisted / brand / admin / VA-management APIs", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of DENIED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must stay 403`).toBe(403);
    }
  });

  it("REGRESSION: an UNFLAGGED VA is 403'd on the SAME creator APIs (byte-identical to today)", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN_BASE);
    for (const path of ALLOWLISTED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must 403 without the flag`).toBe(403);
    }
  });

  it("still keeps a flagged VA OUT of the editor workspace APIs (cross-staff confinement)", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor("/api/editor/students"));
    expect(res.status).toBe(403);
  });
});

describe("dual-account — MANAGER team member (role=CREATOR, no confinement)", () => {
  // Managers are BrandTeamMember role=MANAGER, session role=CREATOR. They are
  // subject to NEITHER the role=BRAND creator wall NOR the editor/VA confinement,
  // so they already reach the creator surface — the round-2 allowlist must leave
  // them exactly as they were, flagged or not.
  it("reaches creator PAGES with the flag (untouched)", async () => {
    mockGetToken.mockResolvedValue({ ...MANAGER_TOKEN_BASE, isCreatorEnabled: true });
    for (const prefix of ["/dashboard", "/campaigns", "/posts"]) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix}`).toBeNull();
      expect(res.status, `${prefix}`).toBe(200);
    }
  });

  it("reaches creator PAGES even WITHOUT the flag (never walled/confined)", async () => {
    mockGetToken.mockResolvedValue(MANAGER_TOKEN_BASE);
    const res = await middleware(reqFor("/dashboard"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("reaches creator APIs with the flag — including ones OUTSIDE the allowlist", async () => {
    // The allowlist governs editor/VA confinement only; a manager hits none of
    // those gates, so even a non-allowlisted creator API is not 403'd for them.
    mockGetToken.mockResolvedValue({ ...MANAGER_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of ["/api/campaigns", "/api/posts", "/api/community/member/todos"]) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path}`).toBe(200);
    }
  });

  it("reaches creator APIs even WITHOUT the flag (untouched by round 2)", async () => {
    mockGetToken.mockResolvedValue(MANAGER_TOKEN_BASE);
    const res = await middleware(reqFor("/api/campaigns"));
    expect(res.status).toBe(200);
  });
});

describe("dual-account — untouched adjacent gates (regression)", () => {
  it("admin gate: a flagged BRAND owner is NOT auto-admitted to /admin", async () => {
    // The flag only opens CREATOR routes; /admin is gated by adminRole, so a
    // flagged non-admin must not slip through.
    mockGetToken.mockResolvedValue({
      role: "BRAND",
      isCreatorEnabled: true,
      adminRole: "USER",
    });
    const res = await middleware(reqFor("/admin"));
    expect(res.status).toBe(307);
    // bounced to /dashboard (non-admin reaching admin surface)
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("the flag never opens /brand for a plain creator", async () => {
    // /brand has its own auth (any token passes the middleware layer, but the
    // page/layout guards enforce brand access) — the flag must not change that
    // gate. A token with the flag but CREATOR role just passes the token check.
    mockGetToken.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: true });
    const res = await middleware(reqFor("/brand/dashboard"));
    // Token present → middleware brand block lets it reach the page guard.
    expect(res.status).toBe(200);
  });
});
