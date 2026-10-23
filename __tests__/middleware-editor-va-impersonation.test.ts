/**
 * Middleware admin act-as exemptions for /editor and /va surfaces.
 *
 * An admin's JWT lacks EDITOR/VA team-membership claims, so the coarse
 * middleware gates would eject them off those surfaces while impersonating
 * editor/VA targets. The admin_impersonation cookie must exempt those guards.
 *
 * The cookie is now VERIFIED (HS256 signature + audience) in middleware, not
 * merely present — see __tests__/middleware-admin-impersonation-forgery.test.ts
 * for the escalation this closed. These tests therefore carry a REAL signed
 * token; a placeholder string would (correctly) exempt nothing.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-middleware-actas-tests";

import {
  ADMIN_IMPERSONATION_COOKIE,
  signAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

/** A genuine admin act-as cookie value (signed with the test NEXTAUTH_SECRET). */
let SIGNED = "";

beforeAll(async () => {
  SIGNED = await signAdminImpersonationToken({
    sessionId: "audit-row-1",
    adminId: "admin-1",
    targetUserId: "target-1",
  });
});

function reqFor(path: string, cookie?: string): NextRequest {
  const headers = cookie ? { cookie } : undefined;
  return new NextRequest(new Request(`https://app.test${path}`, { headers }));
}

describe("middleware — editor/VA admin act-as exemptions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // `id` matches the claim's `adminId` (security, 2026-09-06): middleware now
    // binds a verified act-as cookie to the LIVE session that minted it — the
    // signed-in user IS the claim's admin, and is STILL adminRole ADMIN. The
    // ruling here is unchanged (a real act-as session exempts these gates); the
    // fixture was simply under-specified for it. The unbound cases it used to
    // also admit are pinned as refusals in
    // __tests__/middleware-admin-impersonation-forgery.test.ts.
    mockGetToken.mockResolvedValue({
      id: "admin-1",
      role: "CREATOR",
      adminRole: "ADMIN",
      teamMemberships: [],
    });
  });

  it("lets an admin through /editor while an admin act-as session is live", async () => {
    const res = await middleware(
      reqFor("/editor", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets an admin through /api/editor while an admin act-as session is live", async () => {
    const res = await middleware(
      reqFor("/api/editor/planner", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("still redirects a non-VA without the admin act-as cookie away from /va", async () => {
    const res = await middleware(reqFor("/va"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("lets an admin through /va while an admin act-as session is live", async () => {
    const res = await middleware(
      reqFor("/va", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets an admin through /api/va while an admin act-as session is live", async () => {
    const res = await middleware(
      reqFor("/api/va/creators", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });
});

describe("middleware — /api/va has NO session exemption at all (Ultra #7, INVERTED)", () => {
  const TOKEN = "abc123.def456";
  function reqMethod(path: string, method: string): NextRequest {
    return new NextRequest(new Request(`https://app.test${path}`, { method }));
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  /*
   * TOMBSTONE + INVERSION (2026-08-08).
   *
   * This block used to be "token-guarded ICS calendar feed exemption". It pinned
   * `isPublicCalendarFeed` — the ONE `/api/va/*` path allowed past the VA
   * session blanket: EXACTLY `GET /api/va/calendar/<single-segment-token>`, the
   * per-VA subscribable iCal feed of that VA's PRE/POST `VaWarmupTask` windows.
   * Calendar apps send no auth headers, so the route verified an HMAC token in
   * the path instead. The cases proved the hole was exactly one path wide: a
   * session-less GET got through; a POST to the same path, a sub-path under it,
   * and the authed `/api/va/calendar-url` all still 401'd.
   *
   * The feed and the whole in-app warmup product were deleted, and the
   * exemption went with them. THAT MAKES THE SECURITY POSTURE STRICTER, so the
   * cases are INVERTED rather than dropped: `/api/va/*` must now 401 a
   * session-less GET for EVERY path, including the one that used to be open.
   * If someone re-introduces a public bypass here, these go red.
   */
  it("401s a session-less GET to the FORMER feed path (the exemption is gone)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor(`/api/va/calendar/${TOKEN}`));
    expect(res.status).toBe(401);
  });

  it("401s a session-less GET to /api/va/calendar-url (unchanged)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/api/va/calendar-url"));
    expect(res.status).toBe(401);
  });

  it("401s a POST to the former feed path (unchanged)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqMethod(`/api/va/calendar/${TOKEN}`, "POST"));
    expect(res.status).toBe(401);
  });

  it("401s a sub-path under the former feed path (unchanged)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor(`/api/va/calendar/${TOKEN}/extra`));
    expect(res.status).toBe(401);
  });

  it("401s a session-less GET to any other /api/va route (unchanged)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/api/va/approvals"));
    expect(res.status).toBe(401);
  });

  it("a LOGGED-IN VA still reaches the VA surface (the blanket is not a blanket 401)", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "VA", orgType: "BRAND" }],
    });
    const res = await middleware(reqFor("/api/va/approvals"));
    expect(res.status).toBe(200);
  });
});

