/**
 * tenancy-and-security-01 — a REVOKED (row closed / admin demoted) but still
 * SIGNATURE-VALID `admin_impersonation` cookie keeps exempting the edge
 * confinement gates for the remainder of its 2 h life.
 *
 * `__tests__/middleware-admin-impersonation-forgery.test.ts` (the 2026-08-02
 * fix) closed the FORGERY hole: an unsigned/tampered/wrong-audience cookie
 * exempts nothing. It did NOT close the REVOCATION hole. `middleware.ts:583-586`
 * computes `adminActingAs` from `verifyAdminImpersonationToken(...) !== null` —
 * signature + audience ONLY — and that boolean then exempts the editor
 * confinement (:680), the VA confinement (:788) and the role=BRAND creator wall
 * (:891). Nothing at the edge asks whether the audit row is still LIVE or
 * whether the claim's admin is still an admin; those checks live server-side in
 * lib/admin/impersonation.ts and only decide WHOSE data is served.
 *
 * Black-box repro measured on lane `tenancy_and_security`
 * (db ripplev2_qa_tenancy_and_security, app :3104, stub :4104, WORKER_ROLES none):
 *   1. qa-ts-admin2 (full admin) POST /api/admin/impersonate {userId:"qa-ts-plain"} → 200,
 *      capture the `admin_impersonation` cookie.
 *   2. qa-user-admin PATCH /api/admin {userId:"qa-ts-admin2", adminRole:"USER"} → 200.
 *   3. Give qa-ts-admin2 a BrandTeamMember EDITOR seat and isCreatorEnabled=false,
 *      then log in again (== the state after the 5-minute JWT role refresh).
 *   4. Same session, WITHOUT the cookie:  /api/campaigns 403, /api/posts 403,
 *      /api/dashboard 403, /api/finances 403, /dashboard 307 → /editor.
 *      Same session, WITH the stale cookie: 200, 200, 200, 200, 200.
 *
 * These tests pin the DESIRED behaviour and are RED at v2/qa HEAD.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-ts-01-revocation";

import {
  ADMIN_IMPERSONATION_COOKIE,
  signAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

/** A perfectly-signed cookie minted while the holder WAS a full admin. */
let REVOKED_BUT_SIGNED = "";

beforeAll(async () => {
  REVOKED_BUT_SIGNED = await signAdminImpersonationToken({
    sessionId: "audit-row-closed",
    adminId: "demoted-admin-1",
    targetUserId: "target-1",
  });
});

/** The SAME person after demotion: adminRole USER, an EDITOR seat, no creator opt-in. */
const DEMOTED_EDITOR_TOKEN = {
  sub: "demoted-admin-1",
  id: "demoted-admin-1",
  role: "CREATOR",
  adminRole: "USER",
  adminCapabilities: [],
  isCreatorEnabled: false,
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};

const DEMOTED_VA_TOKEN = {
  ...DEMOTED_EDITOR_TOKEN,
  teamMemberships: [{ role: "VA", orgType: "BRAND" }],
};

function reqFor(path: string, cookie?: string): NextRequest {
  const headers = cookie ? { cookie } : undefined;
  return new NextRequest(new Request(`https://app.test${path}`, { headers }));
}

describe("tenancy-and-security-01: a revoked act-as cookie must exempt nothing", () => {
  beforeEach(() => vi.clearAllMocks());

  // CONTROL — without the cookie the confinement is real. These pass today and
  // exist so a fix that simply deletes the confinement cannot make ts-01 green.
  for (const path of ["/api/campaigns", "/api/posts", "/api/dashboard", "/api/finances"]) {
    it(`CONTROL: a confined EDITOR is 403'd on ${path} with no cookie`, async () => {
      mockGetToken.mockResolvedValue(DEMOTED_EDITOR_TOKEN);
      const res = await middleware(reqFor(path));
      expect(res.status).toBe(403);
    });
  }

  // THE DEFECT — the same requests carrying the revoked-but-signed cookie.
  for (const path of ["/api/campaigns", "/api/posts", "/api/dashboard", "/api/finances"]) {
    it(`403s a confined EDITOR on ${path} carrying a REVOKED signed act-as cookie`, async () => {
      mockGetToken.mockResolvedValue(DEMOTED_EDITOR_TOKEN);
      const res = await middleware(
        reqFor(path, `${ADMIN_IMPERSONATION_COOKIE}=${REVOKED_BUT_SIGNED}`),
      );
      expect(res.status).toBe(403);
    });
  }

  it("still bounces the demoted EDITOR off /dashboard to /editor", async () => {
    mockGetToken.mockResolvedValue(DEMOTED_EDITOR_TOKEN);
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${REVOKED_BUT_SIGNED}`),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/editor");
  });

  it("403s a demoted VA on /api/brand/* carrying a REVOKED signed act-as cookie", async () => {
    mockGetToken.mockResolvedValue(DEMOTED_VA_TOKEN);
    const res = await middleware(
      reqFor("/api/brand/pay-cycles", `${ADMIN_IMPERSONATION_COOKIE}=${REVOKED_BUT_SIGNED}`),
    );
    expect(res.status).toBe(403);
  });
});
