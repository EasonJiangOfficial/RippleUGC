/**
 * tenancy-and-security-02 — a DEMOTED admin can never clear their act-as cookie,
 * and the audit row stays LIVE forever.
 *
 * app/api/admin/impersonate/exit/route.ts:13-15 says, in its own docblock, that
 * it is "Deliberately NOT requireAdmin: an admin demoted mid-session must still
 * be able to clear the cookie." The coarse admin wall at middleware.ts:925-933
 * 403s any token whose `adminRole !== "ADMIN"` and which holds no grant, so the
 * handler is never reached. `/api/auth/clear-impersonation` answers 200 but
 * deletes only `rc_impersonate`, never `admin_impersonation`.
 *
 * Measured on lane `tenancy_and_security` (WORKER_ROLES none):
 *   POST /api/admin/impersonate/exit   → 403 {"error":"Forbidden"}   (Wall 0)
 *   POST /api/auth/clear-impersonation → 200 {"ok":true}             (wrong cookie)
 *   SELECT … FROM "AdminImpersonationSession" WHERE "adminId"='qa-ts-admin2'
 *     → endedAt IS NULL, and nothing can ever close it.
 *
 * RED at v2/qa HEAD: the first assertion gets 403.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-ts-02-exit-reachability";

import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

/** The demoted admin's refreshed JWT: adminRole USER, zero grants. */
const DEMOTED = {
  sub: "demoted-admin-1",
  id: "demoted-admin-1",
  role: "CREATOR",
  adminRole: "USER",
  adminCapabilities: [],
};

function reqFor(path: string): NextRequest {
  return new NextRequest(
    new Request(`https://app.test${path}`, {
      method: "POST",
      headers: { cookie: `${ADMIN_IMPERSONATION_COOKIE}=whatever-they-still-hold` },
    }),
  );
}

describe("tenancy-and-security-02: the exit route must stay reachable after demotion", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lets a demoted admin reach POST /api/admin/impersonate/exit", async () => {
    mockGetToken.mockResolvedValue(DEMOTED);
    const res = await middleware(reqFor("/api/admin/impersonate/exit"));
    // `undefined`/next() means the edge let it through to the handler, which is
    // the whole point of the route's docblock. A 403 here is the defect.
    expect(res?.status ?? 200).not.toBe(403);
  });

  it("CONTROL: the demoted admin is still walled off every other /api/admin route", async () => {
    mockGetToken.mockResolvedValue(DEMOTED);
    const res = await middleware(reqFor("/api/admin/alerts/count"));
    expect(res.status).toBe(403);
  });
});
