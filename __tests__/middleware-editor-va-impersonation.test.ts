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
    mockGetToken.mockResolvedValue({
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

describe("middleware — token-guarded ICS calendar feed exemption (Ultra #7)", () => {
  const TOKEN = "abc123.def456";
  function reqMethod(path: string, method: string): NextRequest {
    return new NextRequest(new Request(`https://app.test${path}`, { method }));
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lets a SESSION-LESS GET reach the feed (calendar apps send no auth)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor(`/api/va/calendar/${TOKEN}`));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets a LOGGED-IN VA reach the feed (public path, not confined)", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "VA", orgType: "BRAND" }],
    });
    const res = await middleware(reqFor(`/api/va/calendar/${TOKEN}`));
    expect(res.status).toBe(200);
  });

  it("still 401s a session-less GET to /api/va/calendar-url (NOT the feed)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/api/va/calendar-url"));
    expect(res.status).toBe(401);
  });

  it("does NOT exempt POST to the feed path (GET-only)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqMethod(`/api/va/calendar/${TOKEN}`, "POST"));
    expect(res.status).toBe(401);
  });

  it("does NOT exempt a sub-path under the feed (exact single segment only)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor(`/api/va/calendar/${TOKEN}/extra`));
    expect(res.status).toBe(401);
  });

  it("still 401s a session-less GET to another /api/va route", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/api/va/today"));
    expect(res.status).toBe(401);
  });
});
