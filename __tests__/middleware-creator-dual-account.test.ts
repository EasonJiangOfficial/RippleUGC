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
 *      to /editor|/va; WITH the flag they reach creator PAGES *and* keep their
 *      own workspace. A KNOWN LIMITATION is pinned: creator `/api/*` stays
 *      403'd (the page-prefix exemption does not cover creator APIs).
 *   4. Impersonation-cookie and admin paths are unchanged (regression).
 *
 * Mirrors the harness in __tests__/middleware-creator-auth.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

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

  it("KNOWN LIMITATION: a flagged editor is STILL 403'd on a creator API", async () => {
    // The page-prefix exemption does not cover creator `/api/*` (they are not in
    // CREATOR_ROUTE_PREFIXES), so the editor-confinement 403 still applies.
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor("/api/campaigns"));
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

  it("KNOWN LIMITATION: a flagged VA is STILL 403'd on a creator API", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor("/api/campaigns"));
    expect(res.status).toBe(403);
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
