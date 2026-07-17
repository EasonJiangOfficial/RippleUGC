/**
 * Unit tests for lib/community/acting-user.ts — resolveActingUserId.
 *
 * The request-less bridge (Route Handlers) that lets creator GET reads serve an
 * IMPERSONATED creator's data. ORG-TYPE AGNOSTIC: returns the impersonated
 * creator id only when the session is valid, a valid cookie's leaderId matches
 * the ORG the session controls (resolved via requireBrandSession, which
 * authorizes owners AND team managers for ANY org type), the target is a CURRENT
 * member of that org, and the audit row is live. Otherwise acts as the session
 * user (or 401s). The COMMUNITY org-type gate was removed — authority over the
 * org + current membership are the trust boundary, so brand owners/managers
 * resolve here exactly like community leaders.
 *
 * verifyImpersonationToken is mocked so we drive the claim directly without
 * signing. prisma, session, brand-auth, and next/headers cookies are mocked.
 *
 * Keying is on the controlled ORG id, not the raw session user id, so a team
 * manager (userId != orgId) works, not only the owner login. For the owner case
 * requireBrandSession returns brandId === userId, so the existing tests still
 * hold by setting the controlled org to LEADER.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    impersonationSession: { findUnique: vi.fn() },
  },
  requireSession: vi.fn(),
  requireBrandSession: vi.fn(),
  cookieStore: { get: vi.fn() },
  verifyImpersonationToken: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: mocks.requireBrandSession,
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => mocks.cookieStore),
}));
vi.mock("@/lib/community/cookie", () => ({
  IMPERSONATION_COOKIE: "rc_impersonate",
  verifyImpersonationToken: mocks.verifyImpersonationToken,
}));

import { resolveActingUserId } from "@/lib/community/acting-user";

const LEADER = "leader-1";
const CREATOR = "creator-1";
const SESSION_ID = "sess-1";

/** Seed requireBrandSession to resolve a controlled community id (or error). */
function seedControlledCommunity(communityId: string | null) {
  if (communityId === null) {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
  } else {
    mocks.requireBrandSession.mockResolvedValue({
      userId: communityId,
      brandId: communityId,
      teamRole: "OWNER",
      error: null,
    });
  }
}

function seedSession(userId: string | null) {
  if (userId === null) {
    mocks.requireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
  } else {
    mocks.requireSession.mockResolvedValue({
      session: { user: { id: userId } },
      userId,
      error: null,
    });
  }
}

describe("lib/community/acting-user — resolveActingUserId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: a cookie value exists; individual tests set the decoded claim.
    mocks.cookieStore.get.mockReturnValue({ value: "cookie-token" });
    // Default: the creator IS a current member (validateImpersonationClaimForSession
    // checks brandMembership in a Promise.all). Tests of other failure modes
    // (org-type, ended, missing/mismatched row) still fail on their condition.
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    // Default owner case: the session controls a community whose id === LEADER
    // (role=BRAND owner login, where userId === communityId). Team-manager tests
    // override this to a distinct community id.
    seedControlledCommunity(LEADER);
  });

  it("401s (propagates requireSession error) when unauthenticated", async () => {
    seedSession(null);

    const result = await resolveActingUserId();

    expect(result.actingUserId).toBeNull();
    expect(result.sessionUserId).toBeNull();
    expect(result.impersonating).toBe(false);
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(401);
  });

  it("acts as self when there is no valid impersonation cookie", async () => {
    seedSession(LEADER);
    mocks.cookieStore.get.mockReturnValue(undefined);
    mocks.verifyImpersonationToken.mockResolvedValue(null);

    const result = await resolveActingUserId();

    expect(result.error).toBeNull();
    expect(result.impersonating).toBe(false);
    expect(result.actingUserId).toBe(LEADER);
    // Not impersonating → sessionUserId mirrors the acting (self) id.
    expect(result.sessionUserId).toBe(LEADER);
    // No impersonation → no bound org; tenant guards never run.
    expect(result.scopeOrgId).toBeNull();
    // Acting as self → no impersonation binding.
    expect(result.leaderId).toBeNull();
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("acts as self when the cookie's leaderId != controlled community (stolen cookie)", async () => {
    seedSession("someone-else");
    // This session controls a different community than the cookie was minted for.
    seedControlledCommunity("someone-else");
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });

    const result = await resolveActingUserId();

    expect(result.impersonating).toBe(false);
    expect(result.actingUserId).toBe("someone-else");
    // Rejected before any authority DB read (the community-id mismatch short
    // circuits before validateImpersonationClaimForSession).
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("acts as self when the session controls no brand org (requireBrandSession error)", async () => {
    seedSession(LEADER);
    seedControlledCommunity(null);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });

    const result = await resolveActingUserId();

    expect(result.impersonating).toBe(false);
    expect(result.actingUserId).toBe(LEADER);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("acts as the creator for a team manager whose community matches the cookie", async () => {
    // Session user id (manager) differs from the controlled community id — the
    // case the communityId keying fixes. requireBrandSession resolves the brand
    // they manage; the cookie was minted for that same community.
    const COMMUNITY = "community-x";
    seedSession("manager-9");
    seedControlledCommunity(COMMUNITY);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: COMMUNITY,
      creatorId: CREATOR,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      leaderId: COMMUNITY,
      creatorId: CREATOR,
    });

    const result = await resolveActingUserId();

    expect(result.error).toBeNull();
    expect(result.impersonating).toBe(true);
    expect(result.actingUserId).toBe(CREATOR);
    // The acting id is the impersonated creator, but sessionUserId stays the
    // real logged-in team manager — the id downstream tenant guards reconcile on.
    expect(result.sessionUserId).toBe("manager-9");
    // The read is BOUND to the community the cookie was minted for — the ONLY
    // org tenant guards may authorize (never every brand the manager manages).
    expect(result.scopeOrgId).toBe(COMMUNITY);
    // CJ-7: the resolved leaderId is the controlled community (used to reconcile).
    expect(result.leaderId).toBe(COMMUNITY);
  });

  it("returns the impersonated creator id for a valid live COMMUNITY session", async () => {
    seedSession(LEADER);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      leaderId: LEADER,
      creatorId: CREATOR,
    });

    const result = await resolveActingUserId();

    expect(result.error).toBeNull();
    expect(result.impersonating).toBe(true);
    expect(result.actingUserId).toBe(CREATOR);
    // Impersonator (session) id is the leader, distinct from the acting creator.
    expect(result.sessionUserId).toBe(LEADER);
    // Owner login: the bound org id === the leaderId claim (=== the org userId).
    expect(result.scopeOrgId).toBe(LEADER);
  });

  it("acts as the creator for a NON-community (brand) org leader", async () => {
    // Org-type agnostic: a brand owner/manager (orgType=BRAND) viewing a current
    // member resolves to the creator exactly like a community leader. The
    // COMMUNITY org-type gate was removed; authority over the org (the leaderId
    // === controlled brandId check, already enforced by requireBrandSession) and
    // current membership are what matter. resolveActingUserId no longer reads
    // user.orgType at all.
    seedSession(LEADER);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });
    mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      leaderId: LEADER,
      creatorId: CREATOR,
    });

    const result = await resolveActingUserId();

    expect(result.error).toBeNull();
    expect(result.impersonating).toBe(true);
    expect(result.actingUserId).toBe(CREATOR);
    // Org-type is never consulted.
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("acts as self when the target is NOT a current member (non-member / other brand's creator)", async () => {
    // Security: a brand cannot impersonate a creator who has no BrandMembership
    // to the org the session controls — even with a validly signed cookie bound
    // to that org. This is the read-layer guard mirroring the start-route 404.
    seedSession(LEADER);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });
    // No membership row for this (org, creator) pair.
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      leaderId: LEADER,
      creatorId: CREATOR,
    });

    const result = await resolveActingUserId();

    expect(result.impersonating).toBe(false);
    expect(result.actingUserId).toBe(LEADER);
  });

  it("acts as self when the audit row has been ended", async () => {
    seedSession(LEADER);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
      endedAt: new Date(),
      leaderId: LEADER,
      creatorId: CREATOR,
    });

    const result = await resolveActingUserId();

    expect(result.impersonating).toBe(false);
    expect(result.actingUserId).toBe(LEADER);
  });

  it("acts as self when the audit row is missing", async () => {
    seedSession(LEADER);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    mocks.prisma.impersonationSession.findUnique.mockResolvedValue(null);

    const result = await resolveActingUserId();

    expect(result.impersonating).toBe(false);
    expect(result.actingUserId).toBe(LEADER);
  });

  it("acts as self when the audit row's creatorId does not match the claim", async () => {
    seedSession(LEADER);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    mocks.prisma.impersonationSession.findUnique.mockResolvedValue({
      endedAt: null,
      leaderId: LEADER,
      creatorId: "different-creator",
    });

    const result = await resolveActingUserId();

    expect(result.impersonating).toBe(false);
    expect(result.actingUserId).toBe(LEADER);
  });
});
