/**
 * VA / EDITOR org-CONTENT access (owner report 2026-08-19).
 *
 * "a org leader tried get VA on ripple to add stuff to resources and call
 * recordings for him but the whole screen is blank ... editors and VAs should
 * have their own dashboards and things shouldn't be gated or locked for them
 * since they're not a creator."
 *
 * A confined staff seat was locked out of the org's Resources library and
 * Recorded calls at BOTH layers — the middleware /va|/editor confinement 403'd
 * the APIs, and `requireOrgSession` refuses a staff seat by design so the
 * routes 403'd them anyway. These assertions fail without the fix.
 *
 * The second half is the load-bearing half: the widening is CONTENT ONLY.
 * Money, roster and team management must still be closed to staff.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";
import {
  isStaffOrgContentApi,
  STAFF_TEAM_ROLE,
} from "@/lib/org/staff-content-access";

const VA_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "VA", orgType: "COMMUNITY" }],
};
const EDITOR_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "COMMUNITY" }],
};
const HEAD_EDITOR_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "HEAD_EDITOR", orgType: "BRAND" }],
};

const req = (path: string, method = "GET") =>
  new NextRequest(new Request(`https://app.test${path}`, { method }));

beforeEach(() => vi.clearAllMocks());

describe("isStaffOrgContentApi", () => {
  it("matches the resources + courses APIs and their children", () => {
    for (const p of [
      "/api/org/resources",
      "/api/org/resources/folders",
      "/api/org/resources/upload-url",
      "/api/org/resources/abc123",
      "/api/community/courses",
      "/api/community/courses/lessons/abc/multipart/create",
    ]) {
      expect(isStaffOrgContentApi(p)).toBe(true);
    }
  });

  it("does NOT match money, roster or lookalike prefixes", () => {
    for (const p of [
      "/api/brand/payments",
      "/api/brand/team/invite-link",
      "/api/org/members",
      "/api/org/resources-export",
      "/api/community/courses-export",
      "/api/community/settings",
      "/api/admin",
    ]) {
      expect(isStaffOrgContentApi(p)).toBe(false);
    }
  });

  it("never resolves staff to an org-authority seat", () => {
    expect(STAFF_TEAM_ROLE).not.toBe("OWNER");
    expect(STAFF_TEAM_ROLE).not.toBe("MANAGER");
  });
});

describe("middleware — confined staff reach the org-content APIs", () => {
  for (const [label, token] of [
    ["VA", VA_TOKEN],
    ["EDITOR", EDITOR_TOKEN],
    ["HEAD_EDITOR", HEAD_EDITOR_TOKEN],
  ] as const) {
    it(`${label}: GET + POST /api/org/resources are not 403'd or bounced`, async () => {
      mockGetToken.mockResolvedValue(token);
      for (const method of ["GET", "POST", "DELETE"]) {
        const res = await middleware(req("/api/org/resources", method));
        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
      }
    });

    it(`${label}: the Recorded-calls builder API is reachable`, async () => {
      mockGetToken.mockResolvedValue(token);
      const res = await middleware(
        req("/api/community/courses?kind=RECORDED_CALLS"),
      );
      expect(res.status).toBe(200);
    });

    it(`${label}: money + roster APIs stay 403`, async () => {
      mockGetToken.mockResolvedValue(token);
      for (const p of [
        "/api/brand/payments",
        "/api/brand/team/invite-link",
        "/api/community/settings",
        "/api/admin/impersonate",
      ]) {
        expect((await middleware(req(p))).status).toBe(403);
      }
    });
  }

  it("the staff workspace pages themselves are unaffected", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
    for (const p of ["/va/resources", "/va/recorded-calls", "/va/today"]) {
      const res = await middleware(req(p));
      expect(res.headers.get("location")).toBeNull();
    }
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    // ⚠️ "/editor/recorded-calls" WAS in this list and is deliberately gone:
    // the owner retired that page on 2026-08-27 (*"recorded calls get rid
    // of"*) and app/editor/recorded-calls/page.tsx is deleted, so there is no
    // longer a page here to keep unbounced. The VA twin above is untouched.
    for (const p of ["/editor/resources"]) {
      expect((await middleware(req(p))).headers.get("location")).toBeNull();
    }
  });

  it("a creator (no staff seat) is unaffected by the exemption", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR", teamMemberships: [] });
    expect((await middleware(req("/api/org/resources"))).status).toBe(200);
  });
});
