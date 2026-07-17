/**
 * lib/community/__tests__/member-access.test.ts — the SHARED community-member
 * guard used by the course/roadmap/lesson member routes, and the ONE
 * impersonation→community reconciliation (J2-3 / panel CV-1 / codex #3).
 *
 * Proves requireCommunityMember rejects a cross-community "view as" BEFORE any
 * target-community membership query (so a leader of A impersonating a member
 * shared with B can never read B's course/roadmap), that own-community view-as
 * still works, and that a non-impersonated member is never reconciled. prisma +
 * resolveActingUserId are mocked (repo convention).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: { brandMembership: { findUnique: vi.fn() } },
  resolveActingUserId: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: mocks.resolveActingUserId,
}));

import {
  requireCommunityMember,
  reconcileImpersonatedCommunity,
  isImpersonationCommunityMismatch,
} from "@/lib/community/member-access";

const COMMUNITY_A = "community-a";
const COMMUNITY_B = "community-b";
const MEMBER = "member-1";

beforeEach(() => {
  vi.clearAllMocks();
  // Default: a non-impersonated live member.
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    impersonating: false,
    leaderId: null,
    error: null,
  });
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({
    joinedAt: new Date("2026-01-01T00:00:00Z"),
  });
});

describe("requireCommunityMember — membership boundary", () => {
  it("returns the member id + joinedAt for a live member (membership keyed on the composite)", async () => {
    const res = await requireCommunityMember(COMMUNITY_A);
    expect(res.error).toBeNull();
    expect(res.memberId).toBe(MEMBER);
    expect(res.joinedAt).toEqual(new Date("2026-01-01T00:00:00Z"));
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: COMMUNITY_A, creatorId: MEMBER } },
      select: { joinedAt: true },
    });
  });

  it("401s (no membership query) when unauthenticated", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: null,
      impersonating: false,
      leaderId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await requireCommunityMember(COMMUNITY_A);
    expect(res.memberId).toBeNull();
    expect(res.error!.status).toBe(401);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("403s a non-member (membership row absent)", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await requireCommunityMember(COMMUNITY_A);
    expect(res.memberId).toBeNull();
    expect(res.error!.status).toBe(403);
  });
});

describe("requireCommunityMember — J2-3 impersonation→community reconciliation", () => {
  it("404s a cross-community view-as BEFORE any membership query", async () => {
    // A leader of A impersonating a member shared with B tries to read B's
    // course/roadmap → bound to leaderId A, rejected for B.
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      impersonating: true,
      leaderId: COMMUNITY_A,
      error: null,
    });
    const res = await requireCommunityMember(COMMUNITY_B);
    expect(res.memberId).toBeNull();
    expect(res.error!.status).toBe(404);
    // Reconciliation short-circuits ahead of the membership read — leaks nothing.
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("admits an OWN-community view-as (leaderId === communityId) — membership still checked", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      impersonating: true,
      leaderId: COMMUNITY_A,
      error: null,
    });
    const res = await requireCommunityMember(COMMUNITY_A);
    expect(res.error).toBeNull();
    expect(res.memberId).toBe(MEMBER);
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalled();
  });

  it("never reconciles a NON-impersonated member even with a stale leaderId", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      impersonating: false,
      leaderId: COMMUNITY_B, // stale/irrelevant — impersonating is false
      error: null,
    });
    const res = await requireCommunityMember(COMMUNITY_A);
    expect(res.error).toBeNull();
    expect(res.memberId).toBe(MEMBER);
  });
});

describe("reconciliation predicate + response wrapper", () => {
  it("isImpersonationCommunityMismatch: true only when impersonating AND leaderId differs", () => {
    expect(isImpersonationCommunityMismatch({ impersonating: true, leaderId: COMMUNITY_B }, COMMUNITY_A)).toBe(true);
    expect(isImpersonationCommunityMismatch({ impersonating: true, leaderId: COMMUNITY_A }, COMMUNITY_A)).toBe(false);
    expect(isImpersonationCommunityMismatch({ impersonating: false, leaderId: COMMUNITY_B }, COMMUNITY_A)).toBe(false);
    expect(isImpersonationCommunityMismatch({ impersonating: true, leaderId: null }, COMMUNITY_A)).toBe(true);
  });

  it("reconcileImpersonatedCommunity: 404 response on mismatch, null otherwise", () => {
    const mismatch = reconcileImpersonatedCommunity({ impersonating: true, leaderId: COMMUNITY_B }, COMMUNITY_A);
    expect(mismatch).not.toBeNull();
    expect(mismatch!.status).toBe(404);
    expect(reconcileImpersonatedCommunity({ impersonating: true, leaderId: COMMUNITY_A }, COMMUNITY_A)).toBeNull();
    expect(reconcileImpersonatedCommunity({ impersonating: false, leaderId: null }, COMMUNITY_A)).toBeNull();
  });
});
