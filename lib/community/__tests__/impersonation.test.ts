/**
 * Unit tests for lib/community/impersonation.ts — read-only "View as".
 *
 * The trust model is ORG-TYPE AGNOSTIC (brand AND community): the COMMUNITY
 * org-type gate was removed and replaced by "caller proves org authority +
 * target is a current member". Covers the four exported helpers:
 *  - startImpersonation: validates the target is a current member (NO org-type
 *    check — the caller proves authority), creates the audit row, returns a
 *    signed httpOnly cookie directive (and the 404 path).
 *  - resolveImpersonation: returns the impersonated creator id only when the
 *    cookie is valid, its leaderId matches the org the live session controls,
 *    the target is a current member, and the audit row is live; else acts as
 *    self.
 *  - endImpersonation: closes the live audit row and clears the cookie.
 *  - assertNotImpersonatingMutation: 403s any non-GET while a cookie is present
 *    (exit route exempt), passes GET/HEAD/OPTIONS through.
 *
 * jose (cookie sign/verify) runs live with a test NEXTAUTH_SECRET so the cookie
 * produced by startImpersonation is the same value resolveImpersonation reads.
 * prisma, next-auth/jwt getToken, and next/headers cookies are mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-community-impersonation-tests";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    impersonationSession: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    // resolveImpersonation resolves the controlled community via $queryRaw on
    // BrandTeamMember for non-BRAND (team manager) sessions. Default: empty.
    $queryRaw: vi.fn(async () => [] as Array<{ brandId: string }>),
  },
  getToken: vi.fn(),
  cookieStore: { get: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth/jwt", () => ({ getToken: mocks.getToken }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => mocks.cookieStore),
}));
// brand-auth is imported by the module but not exercised by these helpers.
vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: vi.fn() }));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import {
  startImpersonation,
  resolveImpersonation,
  endImpersonation,
  assertNotImpersonatingMutation,
  IMPERSONATION_COOKIE,
} from "@/lib/community/impersonation";
import { verifyImpersonationToken } from "@/lib/community/cookie";

const LEADER = "leader-1";
const CREATOR = "creator-1";
const SESSION_ID = "sess-1";

/** Build a NextRequest with an optional impersonation cookie + method. */
function buildReq(opts: {
  method?: string;
  cookie?: string;
  path?: string;
}): NextRequest {
  const url = `https://app.test${opts.path ?? "/api/dashboard"}`;
  const headers: Record<string, string> = {};
  if (opts.cookie) headers["cookie"] = `${IMPERSONATION_COOKIE}=${opts.cookie}`;
  return new NextRequest(url, {
    method: opts.method ?? "GET",
    headers,
  });
}

describe("lib/community/impersonation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("startImpersonation", () => {
    it("creates an audit row and returns a signed httpOnly cookie", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
      mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mocks.prisma.impersonationSession.create.mockResolvedValue({
        id: SESSION_ID,
      });

      const result = await startImpersonation(LEADER, CREATOR);

      expect(result.error).toBeNull();
      expect(result.session).toEqual({
        sessionId: SESSION_ID,
        leaderId: LEADER,
        creatorId: CREATOR,
      });

      // Audit row created for this leader→creator pair.
      expect(mocks.prisma.impersonationSession.create).toHaveBeenCalledWith({
        data: { leaderId: LEADER, creatorId: CREATOR },
        select: { id: true },
      });
      // Member lookup uses the automatic-access compound key.
      expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
        where: { brandId_creatorId: { brandId: LEADER, creatorId: CREATOR } },
        select: { id: true },
      });

      // Cookie directive: httpOnly, lax, rooted, 2h.
      const cookie = result.cookie!;
      expect(cookie.name).toBe(IMPERSONATION_COOKIE);
      expect(cookie.httpOnly).toBe(true);
      expect(cookie.sameSite).toBe("lax");
      expect(cookie.path).toBe("/");
      expect(cookie.maxAge).toBe(2 * 60 * 60);

      // Cookie value is a real, verifiable signed claim.
      const decoded = await verifyImpersonationToken(cookie.value);
      expect(decoded).toEqual({
        sessionId: SESSION_ID,
        leaderId: LEADER,
        creatorId: CREATOR,
      });
    });

    it("succeeds for a NON-community (brand) org when the target is a member", async () => {
      // The COMMUNITY org-type gate was removed: startImpersonation is org-type
      // agnostic. The CALLER (the brand vs community start route) proves the
      // session is authorized for `orgId`; here the only remaining gate is
      // current membership. A brand org (orgType=BRAND) now succeeds. Note the
      // function no longer reads user.orgType at all.
      mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mocks.prisma.impersonationSession.create.mockResolvedValue({
        id: SESSION_ID,
      });

      const result = await startImpersonation(LEADER, CREATOR);

      expect(result.error).toBeNull();
      expect(result.session).toEqual({
        sessionId: SESSION_ID,
        leaderId: LEADER,
        creatorId: CREATOR,
      });
      expect(mocks.prisma.impersonationSession.create).toHaveBeenCalled();
      // Org-type is NOT consulted — authority is the caller's responsibility.
      expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it("404s when the target creator is not a member (no row created)", async () => {
      mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);

      const result = await startImpersonation(LEADER, CREATOR);

      expect(result.session).toBeNull();
      expect(result.error!.status).toBe(404);
      expect(mocks.prisma.impersonationSession.create).not.toHaveBeenCalled();
    });
  });

  describe("resolveImpersonation", () => {
    /** Sign a live claim cookie via startImpersonation for round-trip reads. */
    async function signedCookie(claim = {
      leaderId: LEADER,
      creatorId: CREATOR,
      sessionId: SESSION_ID,
    }): Promise<string> {
      mocks.prisma.user.findUnique.mockResolvedValueOnce({
        orgType: "COMMUNITY",
      });
      mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({
        id: "m-1",
      });
      mocks.prisma.impersonationSession.create.mockResolvedValueOnce({
        id: claim.sessionId,
      });
      const r = await startImpersonation(claim.leaderId, claim.creatorId);
      return r.cookie!.value;
    }

    it("returns the impersonated creator id for a valid live session", async () => {
      const cookie = await signedCookie();
      mocks.getToken.mockResolvedValue({ id: LEADER, role: "BRAND" });
      // Resolve-path authority checks (the signedCookie() Once-mocks above were
      // consumed by startImpersonation): leader is still a COMMUNITY org and the
      // creator is still a member.
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
      mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
        endedAt: null,
        leaderId: LEADER,
        creatorId: CREATOR,
      });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(true);
      expect(state.readOnly).toBe(true);
      expect(state.effectiveUserId).toBe(CREATOR);
      expect(state.claim).toEqual({
        sessionId: SESSION_ID,
        leaderId: LEADER,
        creatorId: CREATOR,
      });
    });

    it("resolves a team manager's controlled community (userId != communityId)", async () => {
      // The cookie is minted for the COMMUNITY id, but the live session is a
      // team manager whose userId differs. resolveControlledCommunityId looks up
      // BrandTeamMember to find the brand they manage and matches the claim.
      const COMMUNITY = "community-1";
      const MANAGER = "manager-9";
      const cookie = await signedCookie({
        leaderId: COMMUNITY,
        creatorId: CREATOR,
        sessionId: SESSION_ID,
      });
      mocks.getToken.mockResolvedValue({ id: MANAGER, role: "MANAGER" });
      // Team-member lookup returns the community they manage.
      mocks.prisma.$queryRaw.mockResolvedValue([{ brandId: COMMUNITY }]);
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
      mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
      mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
        endedAt: null,
        leaderId: COMMUNITY,
        creatorId: CREATOR,
      });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(true);
      expect(state.effectiveUserId).toBe(CREATOR);
      expect(state.claim?.leaderId).toBe(COMMUNITY);
    });

    it("rejects a team manager whose community != the cookie's community", async () => {
      const cookie = await signedCookie({
        leaderId: "community-1",
        creatorId: CREATOR,
        sessionId: SESSION_ID,
      });
      mocks.getToken.mockResolvedValue({ id: "manager-9", role: "MANAGER" });
      // Manager controls a DIFFERENT community → claim must be rejected.
      mocks.prisma.$queryRaw.mockResolvedValue([{ brandId: "community-2" }]);

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
      expect(state.effectiveUserId).toBe("manager-9");
      // Never hits the audit row when the community check fails.
      expect(
        mocks.prisma.impersonationSession.findUnique,
      ).not.toHaveBeenCalled();
    });

    it("acts as self (no impersonation) when no cookie is present", async () => {
      mocks.getToken.mockResolvedValue({ id: LEADER, role: "BRAND" });

      const state = await resolveImpersonation(buildReq({}));

      expect(state.isImpersonating).toBe(false);
      expect(state.readOnly).toBe(false);
      expect(state.effectiveUserId).toBe(LEADER);
      expect(state.claim).toBeNull();
      // No DB read needed when there's no cookie.
      expect(
        mocks.prisma.impersonationSession.findUnique,
      ).not.toHaveBeenCalled();
    });

    it("stolen-cookie guard: rejects when cookie leaderId != session id", async () => {
      const cookie = await signedCookie();
      // A different live user holds the cookie.
      mocks.getToken.mockResolvedValue({ id: "someone-else", role: "BRAND" });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
      expect(state.effectiveUserId).toBe("someone-else");
      expect(state.claim).toBeNull();
      // Never hits the audit row when the leader check fails.
      expect(
        mocks.prisma.impersonationSession.findUnique,
      ).not.toHaveBeenCalled();
    });

    it("rejects when the audit row has been ended (endedAt set)", async () => {
      const cookie = await signedCookie();
      mocks.getToken.mockResolvedValue({ id: LEADER, role: "BRAND" });
      mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
        endedAt: new Date(),
        leaderId: LEADER,
        creatorId: CREATOR,
      });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
      expect(state.effectiveUserId).toBe(LEADER);
    });

    it("rejects when the audit row is missing", async () => {
      const cookie = await signedCookie();
      mocks.getToken.mockResolvedValue({ id: LEADER, role: "BRAND" });
      mocks.prisma.impersonationSession.findUnique.mockResolvedValue(null);

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
    });

    it("acts as self when there is no live session JWT", async () => {
      const cookie = await signedCookie();
      mocks.getToken.mockResolvedValue(null);

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
      expect(state.effectiveUserId).toBeNull();
    });
  });

  // ── BRAND-side impersonation (org-type agnostic) ────────────────────────────
  // Same engine, same signed cookie, same DB-authority checks — but the org is a
  // plain BRAND (orgType not consulted). These exercise the generalized trust
  // model end-to-end for the brand surface.
  describe("resolveImpersonation · BRAND org", () => {
    const BRAND = "brand-1";
    const MGR = "manager-9";
    const MEMBER = "member-1";

    /** Mint a live signed cookie bound to a brand org (no orgType dependency). */
    async function brandCookie(
      leaderId = BRAND,
      creatorId = MEMBER,
    ): Promise<string> {
      mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({
        id: "bm-1",
      });
      mocks.prisma.impersonationSession.create.mockResolvedValueOnce({
        id: SESSION_ID,
      });
      const r = await startImpersonation(leaderId, creatorId);
      return r.cookie!.value;
    }

    it("a brand OWNER (role=BRAND, userId===brandId) views a current member", async () => {
      const cookie = await brandCookie(BRAND, MEMBER);
      mocks.getToken.mockResolvedValue({ id: BRAND, role: "BRAND" });
      mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
      mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
        endedAt: null,
        leaderId: BRAND,
        creatorId: MEMBER,
      });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(true);
      expect(state.readOnly).toBe(true);
      expect(state.effectiveUserId).toBe(MEMBER);
    });

    it("a brand MANAGER (team member, userId != brandId) views a current member", async () => {
      const cookie = await brandCookie(BRAND, MEMBER);
      mocks.getToken.mockResolvedValue({ id: MGR, role: "MANAGER" });
      // resolveControlledOrgId looks up BrandTeamMember → the brand they manage.
      mocks.prisma.$queryRaw.mockResolvedValue([{ brandId: BRAND }]);
      mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
      mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
        endedAt: null,
        leaderId: BRAND,
        creatorId: MEMBER,
      });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(true);
      expect(state.effectiveUserId).toBe(MEMBER);
      expect(state.claim?.leaderId).toBe(BRAND);
    });

    it("REJECTS a non-member: brand controls the org but target has no membership", async () => {
      const cookie = await brandCookie(BRAND, MEMBER);
      mocks.getToken.mockResolvedValue({ id: BRAND, role: "BRAND" });
      // No membership row for this (org, creator) pair → reject.
      mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
      mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
        endedAt: null,
        leaderId: BRAND,
        creatorId: MEMBER,
      });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
      expect(state.effectiveUserId).toBe(BRAND);
    });

    it("REJECTS another brand's creator: cookie bound to brand-A, session controls brand-B", async () => {
      // Cookie minted for brand-A. The live session is a manager who controls a
      // DIFFERENT brand (brand-B). The leaderId-vs-controlled-org mismatch
      // rejects before any authority DB read — a brand cannot reach into another
      // brand's creators even with a validly signed cookie.
      const cookie = await brandCookie("brand-A", MEMBER);
      mocks.getToken.mockResolvedValue({ id: MGR, role: "MANAGER" });
      mocks.prisma.$queryRaw.mockResolvedValue([{ brandId: "brand-B" }]);

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
      expect(state.effectiveUserId).toBe(MGR);
      expect(
        mocks.prisma.impersonationSession.findUnique,
      ).not.toHaveBeenCalled();
    });

    it("REJECTS a stolen cookie: brand cookie held by an unrelated session user", async () => {
      const cookie = await brandCookie(BRAND, MEMBER);
      // A different live user holds the cookie and controls no matching org.
      mocks.getToken.mockResolvedValue({ id: "thief-7", role: "BRAND" });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
      expect(state.effectiveUserId).toBe("thief-7");
      expect(
        mocks.prisma.impersonationSession.findUnique,
      ).not.toHaveBeenCalled();
    });

    it("REJECTS when the brand impersonation audit row is ended", async () => {
      const cookie = await brandCookie(BRAND, MEMBER);
      mocks.getToken.mockResolvedValue({ id: BRAND, role: "BRAND" });
      mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
      mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
        endedAt: new Date(),
        leaderId: BRAND,
        creatorId: MEMBER,
      });

      const state = await resolveImpersonation(buildReq({ cookie }));

      expect(state.isImpersonating).toBe(false);
      expect(state.effectiveUserId).toBe(BRAND);
    });
  });

  describe("endImpersonation", () => {
    async function freshSignedCookie(): Promise<string> {
      mocks.prisma.user.findUnique.mockResolvedValueOnce({
        orgType: "COMMUNITY",
      });
      mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({
        id: "m-1",
      });
      mocks.prisma.impersonationSession.create.mockResolvedValueOnce({
        id: SESSION_ID,
      });
      const r = await startImpersonation(LEADER, CREATOR);
      return r.cookie!.value;
    }

    it("closes the live audit row and returns a clearing cookie", async () => {
      const cookie = await freshSignedCookie();
      mocks.cookieStore.get.mockReturnValue({ value: cookie });
      mocks.prisma.impersonationSession.updateMany.mockResolvedValue({
        count: 1,
      });

      const result = await endImpersonation();

      expect(result).not.toBeNull();
      expect(result!.cookie.name).toBe(IMPERSONATION_COOKIE);
      expect(result!.cookie.value).toBe("");
      expect(result!.cookie.maxAge).toBe(0);

      expect(
        mocks.prisma.impersonationSession.updateMany,
      ).toHaveBeenCalledWith({
        where: { id: SESSION_ID, endedAt: null },
        data: { endedAt: expect.any(Date) },
      });
    });

    it("returns null when there is no cookie at all", async () => {
      mocks.cookieStore.get.mockReturnValue(undefined);

      const result = await endImpersonation();

      expect(result).toBeNull();
      expect(
        mocks.prisma.impersonationSession.updateMany,
      ).not.toHaveBeenCalled();
    });

    it("clears a stale/invalid cookie without touching the DB", async () => {
      mocks.cookieStore.get.mockReturnValue({ value: "garbage-not-a-jwt" });

      const result = await endImpersonation();

      expect(result).not.toBeNull();
      expect(result!.cookie.value).toBe("");
      expect(result!.cookie.maxAge).toBe(0);
      expect(
        mocks.prisma.impersonationSession.updateMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe("assertNotImpersonatingMutation", () => {
    it("passes GET through even with a cookie present", () => {
      const res = assertNotImpersonatingMutation(
        buildReq({ method: "GET", cookie: "anything" }),
      );
      expect(res).toBeNull();
    });

    it("passes HEAD and OPTIONS through", () => {
      expect(
        assertNotImpersonatingMutation(
          buildReq({ method: "HEAD", cookie: "anything" }),
        ),
      ).toBeNull();
      expect(
        assertNotImpersonatingMutation(
          buildReq({ method: "OPTIONS", cookie: "anything" }),
        ),
      ).toBeNull();
    });

    it("passes non-GET through when no impersonation cookie is present", () => {
      const res = assertNotImpersonatingMutation(buildReq({ method: "POST" }));
      expect(res).toBeNull();
    });

    it("403s a POST while the impersonation cookie is present", () => {
      const res = assertNotImpersonatingMutation(
        buildReq({ method: "POST", cookie: "anything" }),
      );
      expect(res).not.toBeNull();
      expect(res!.status).toBe(403);
    });

    it("403s PUT/PATCH/DELETE while impersonating", () => {
      for (const method of ["PUT", "PATCH", "DELETE"]) {
        const res = assertNotImpersonatingMutation(
          buildReq({ method, cookie: "anything" }),
        );
        expect(res!.status).toBe(403);
      }
    });

    it("exempts the exit route so a leader can always end the session", () => {
      const res = assertNotImpersonatingMutation(
        buildReq({
          method: "POST",
          cookie: "anything",
          path: "/api/community/impersonate/exit",
        }),
      );
      expect(res).toBeNull();
    });

    it("403s non-GET on a BRAND api path while impersonating (org-agnostic block)", () => {
      // The read-only block keys off cookie presence + method, NOT orgType or
      // path, so a brand impersonator is blocked from mutating /api/brand routes
      // exactly like a community impersonator. This is the same boundary the
      // middleware enforces for every /api/ request.
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const res = assertNotImpersonatingMutation(
          buildReq({
            method,
            cookie: "anything",
            path: "/api/brand/creators/creator-1/remove",
          }),
        );
        expect(res!.status).toBe(403);
      }
    });

    it("does NOT exempt the BRAND start route — it is only reachable WITHOUT a cookie", () => {
      // Starting brand impersonation is a POST, but it is initiated before any
      // rc_impersonate cookie exists, so the block never applies. Once a cookie
      // IS present, even the start route is correctly blocked (only the exit
      // route is exempt) — preventing nesting/re-entry while impersonating.
      const res = assertNotImpersonatingMutation(
        buildReq({
          method: "POST",
          cookie: "anything",
          path: "/api/brand/impersonate/creator-1",
        }),
      );
      expect(res!.status).toBe(403);
    });
  });
});
