/**
 * Unit tests for lib/community/acting-user.ts — resolveActingUserId.
 *
 * The request-less bridge (Route Handlers) that lets creator GET reads serve an
 * IMPERSONATED creator's data. Returns the impersonated creator id only when:
 * the session is valid, a valid cookie's leaderId matches the session id, the
 * leader is still a COMMUNITY org, and the audit row is live. Otherwise acts as
 * the session user (or 401s).
 *
 * verifyImpersonationToken is mocked so we drive the claim directly without
 * signing. prisma, session, and next/headers cookies are mocked.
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
  cookieStore: { get: vi.fn() },
  verifyImpersonationToken: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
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
  });

  it("401s (propagates requireSession error) when unauthenticated", async () => {
    seedSession(null);

    const result = await resolveActingUserId();

    expect(result.actingUserId).toBeNull();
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
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("acts as self when the cookie's leaderId != session id (stolen cookie)", async () => {
    seedSession("someone-else");
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });

    const result = await resolveActingUserId();

    expect(result.impersonating).toBe(false);
    expect(result.actingUserId).toBe("someone-else");
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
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
  });

  it("acts as self when the leader is no longer a COMMUNITY org", async () => {
    seedSession(LEADER);
    mocks.verifyImpersonationToken.mockResolvedValue({
      sessionId: SESSION_ID,
      leaderId: LEADER,
      creatorId: CREATOR,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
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
