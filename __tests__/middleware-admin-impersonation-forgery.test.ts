/**
 * C1 (CRITICAL) — a FORGED `admin_impersonation` cookie must lift NOTHING.
 *
 * The bug: middleware.ts gated the editor/VA confinement exemptions (and the
 * role=BRAND creator wall) on `req.cookies.has(ADMIN_IMPERSONATION_COOKIE)` —
 * PRESENCE ONLY. The real cookie is httpOnly so client JS can never READ one,
 * but nothing stopped any logged-in staff seat from MINTING one:
 *
 *     document.cookie = "admin_impersonation=x; path=/"
 *
 * …which walked an EDITOR/VA straight out of their /editor|/va confinement and
 * into /api/brand/*. It did NOT 401 downstream, because
 * lib/admin/effective-user.ts fails the forged signature and passes the ORIGINAL
 * session through — so the request landed as the REAL editor, whom
 * lib/brand-auth.ts then resolved as a brand MANAGER. That downstream
 * pass-through is the mechanism of the escalation, not a mitigation.
 *
 * These tests pin BOTH directions:
 *   - a forged / tampered / wrong-audience cookie exempts nothing, and
 *   - a genuinely signed cookie still exempts everything it used to (a security
 *     fix that locks real admins out of act-as is a worse outage than the bug).
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-admin-actas-forgery-tests";

import {
  ADMIN_IMPERSONATION_COOKIE,
  signAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";
import { signImpersonationToken } from "@/lib/community/cookie";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

/** What an attacker can actually set from the browser console. */
const FORGED = "x";

let SIGNED = "";
let TAMPERED = "";
/** A community "View as" token: same secret + same HS256, different audience. */
let WRONG_AUDIENCE = "";

beforeAll(async () => {
  SIGNED = await signAdminImpersonationToken({
    sessionId: "audit-row-1",
    adminId: "admin-1",
    targetUserId: "target-1",
  });
  const [header, , signature] = SIGNED.split(".");
  const forgedPayload = Buffer.from(
    JSON.stringify({
      sessionId: "audit-row-1",
      adminId: "editor-1",
      targetUserId: "victim-1",
    }),
  ).toString("base64url");
  TAMPERED = `${header}.${forgedPayload}.${signature}`;
  WRONG_AUDIENCE = await signImpersonationToken({
    sessionId: "row-9",
    leaderId: "leader-1",
    creatorId: "creator-1",
  });
});

function reqFor(path: string, cookie?: string): NextRequest {
  const headers = cookie ? { cookie } : undefined;
  return new NextRequest(new Request(`https://app.test${path}`, { headers }));
}

/** A real EDITOR staff session (BrandTeamMember role EDITOR, global CREATOR). */
const EDITOR_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};

/** A real VA staff session. */
const VA_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "VA", orgType: "BRAND" }],
};

describe("middleware — a forged admin_impersonation cookie lifts NO confinement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  for (const [label, value] of [
    ["an unsigned junk value", () => FORGED],
    ["a signature-tampered token", () => TAMPERED],
    ["a community View-as token replayed under the admin cookie name", () =>
      WRONG_AUDIENCE],
  ] as const) {
    it(`403s an EDITOR on /api/brand/* with ${label}`, async () => {
      mockGetToken.mockResolvedValue(EDITOR_TOKEN);
      const res = await middleware(
        reqFor(
          "/api/brand/creators/creator-1/payment-override",
          `${ADMIN_IMPERSONATION_COOKIE}=${value()}`,
        ),
      );
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe("Forbidden");
    });

    it(`still bounces an EDITOR off /dashboard to /editor with ${label}`, async () => {
      mockGetToken.mockResolvedValue(EDITOR_TOKEN);
      const res = await middleware(
        reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${value()}`),
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/editor");
    });

    it(`403s a VA on /api/brand/* with ${label}`, async () => {
      mockGetToken.mockResolvedValue(VA_TOKEN);
      const res = await middleware(
        reqFor(
          "/api/brand/pay-cycles",
          `${ADMIN_IMPERSONATION_COOKIE}=${value()}`,
        ),
      );
      expect(res.status).toBe(403);
    });

    it(`still bounces a VA off /dashboard to /va with ${label}`, async () => {
      mockGetToken.mockResolvedValue(VA_TOKEN);
      const res = await middleware(
        reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${value()}`),
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/va");
    });

    it(`still redirects a NON-editor off /editor with ${label}`, async () => {
      mockGetToken.mockResolvedValue({ role: "CREATOR", teamMemberships: [] });
      const res = await middleware(
        reqFor("/editor", `${ADMIN_IMPERSONATION_COOKIE}=${value()}`),
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/dashboard");
    });

    it(`still ejects a flagless BRAND owner off a creator page with ${label}`, async () => {
      mockGetToken.mockResolvedValue({ role: "BRAND" });
      const res = await middleware(
        reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${value()}`),
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
    });
  }
});

/**
 * ⛳ MOVED TO THE NEW RULING (security, 2026-09-06), NOT WEAKENED.
 *
 * The three tests that used to live here pinned "a genuinely signed cookie
 * exempts, whoever presents it" — an EDITOR_TOKEN, a VA_TOKEN and a bare
 * `{ role: "BRAND" }` each walked out of confinement on `SIGNED`. That WAS the
 * ruling when only forgery was in scope, and it is the defect this block now
 * pins the other way round: the signature proves the cookie is ours, not who is
 * holding it, and the token stays valid for its full 2h no matter what happens
 * in between (`endAdminImpersonation` closes the audit row, which the edge
 * cannot read; a demotion strips the account's privileges, which the cookie
 * ignored). Both left a confined editor / VA / flagless BRAND account inside the
 * creator product on a real, in-date cookie.
 *
 * The same three scenarios are kept below, asserting the new ruling — and the
 * exemption is re-pinned underneath with the session it actually belongs to, so
 * this still cannot land as a lockout of real admins.
 */
describe("middleware — a SIGNED act-as cookie exempts nobody but its own admin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("403s an EDITOR on /api/brand/* holding a real, in-date, signed cookie", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    const res = await middleware(
      reqFor(
        "/api/brand/creators/creator-1/payment-override",
        `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`,
      ),
    );
    expect(res.status).toBe(403);
  });

  it("still bounces a VA off /dashboard holding a real, in-date, signed cookie", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/va");
  });

  it("still ejects a flagless BRAND owner holding a real, in-date, signed cookie", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("ejects the DEMOTED admin the cookie was minted for", async () => {
    // Same user id as the claim — the only thing that changed is that the row
    // is no longer ADMIN, which the ~5-min role refresh writes into the token.
    // This is the demotion half of the blocker.
    mockGetToken.mockResolvedValue({
      id: "admin-1",
      role: "BRAND",
      adminRole: "USER",
    });
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("ejects a DIFFERENT full admin presenting another admin's cookie", async () => {
    // Still an ADMIN, but not the one named in the claim. The binding is on
    // BOTH conjuncts, not either.
    mockGetToken.mockResolvedValue({
      id: "admin-2",
      role: "BRAND",
      adminRole: "ADMIN",
    });
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });
});

/** A real, live full-admin session — the one the SIGNED claim names. */
const ACTING_ADMIN_TOKEN = {
  id: "admin-1",
  role: "BRAND",
  adminRole: "ADMIN",
};

describe("middleware — the real act-as session still exempts everything it did", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lets the acting admin stay on a creator page (BRAND-role admin acting as a creator)", async () => {
    mockGetToken.mockResolvedValue(ACTING_ADMIN_TOKEN);
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets the acting admin open the /editor workspace of the seat they act as", async () => {
    mockGetToken.mockResolvedValue(ACTING_ADMIN_TOKEN);
    const res = await middleware(
      reqFor("/editor", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets the acting admin open /va the same way", async () => {
    mockGetToken.mockResolvedValue(ACTING_ADMIN_TOKEN);
    const res = await middleware(
      reqFor("/va", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("costs no extra getToken when no act-as cookie is presented", async () => {
    // The binding read is skipped entirely for ordinary traffic — the JWT
    // decrypt only runs once a VERIFIED claim is in hand.
    mockGetToken.mockResolvedValue(ACTING_ADMIN_TOKEN);
    await middleware(reqFor("/dashboard"));
    const withoutCookie = mockGetToken.mock.calls.length;

    vi.clearAllMocks();
    mockGetToken.mockResolvedValue(ACTING_ADMIN_TOKEN);
    await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(mockGetToken.mock.calls.length).toBe(withoutCookie + 1);
  });
});
