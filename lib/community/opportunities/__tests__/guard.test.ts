/**
 * lib/community/opportunities/__tests__/guard.test.ts —
 * requireCommunityMemberForOpportunities.
 *
 * The hardened MEMBER guard (plan §3.0 / F4 / F11). Ordering matters: a
 * non-member must be rejected (403) BEFORE the feature flag is consulted, so a
 * non-member can never learn whether the community has opportunities enabled;
 * and BOTH role AND orgType are checked (a BRAND-role/BRAND-orgType org, or a
 * CREATOR, must 404 even though the flag defaults true).
 *
 * prisma + resolveActingUserId are mocked (repo convention). This proves the
 * GUARD LOGIC only — the AUTHORITATIVE membership check on member WRITE paths is
 * the lock-order step-2 FOR UPDATE re-read, DEFERRED to a real-DB lane (see
 * run-ledger CONCERN).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
  },
  resolveActingUserId: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: mocks.resolveActingUserId,
}));

import { requireCommunityMemberForOpportunities } from "@/lib/community/opportunities/guard";

const COMMUNITY_A = "community-a";
const MEMBER = "member-1";

function seedActing(userId: string | null) {
  if (userId === null) {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: null,
      impersonating: false,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
  } else {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: userId,
      impersonating: false,
      error: null,
    });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: a valid COMMUNITY org with the flag ON, and a live membership.
  seedActing(MEMBER);
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "COMMUNITY",
    opportunitiesEnabled: true,
  });
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ creatorId: MEMBER });
});

describe("requireCommunityMemberForOpportunities — HAPPY path", () => {
  it("returns the verified member context for a COMMUNITY member with the flag ON", async () => {
    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.error).toBeNull();
    expect(res.memberId).toBe(MEMBER);
    expect(res.communityId).toBe(COMMUNITY_A);
    expect(res.opportunitiesEnabled).toBe(true);
    // communityId came from the caller (path), bound before the org lookup.
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: COMMUNITY_A },
      select: { role: true, orgType: true, opportunitiesEnabled: true },
    });
    // membership keyed by the composite (brandId=community, creatorId=member).
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: COMMUNITY_A, creatorId: MEMBER } },
      select: { creatorId: true },
    });
  });
});

describe("requireCommunityMemberForOpportunities — NEGATIVE / edge", () => {
  it("401s when unauthenticated (no org/membership lookup at all)", async () => {
    seedActing(null);

    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.memberId).toBeNull();
    expect(res.error).not.toBeNull();
    expect(res.error!.status).toBe(401);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("404s when the org row does not exist (never a 403/500)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);

    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.memberId).toBeNull();
    expect(res.error!.status).toBe(404);
    // Short-circuits before ever touching membership.
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("404s a BRAND-orgType org even though the flag defaults true (F11: orgType checked, not flag)", async () => {
    // The exact F11 trap: opportunitiesEnabled true must NOT admit a non-COMMUNITY org.
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "BRAND",
      opportunitiesEnabled: true,
    });

    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.error!.status).toBe(404);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("404s a role!=BRAND org even with orgType COMMUNITY (BOTH fields checked, F11)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      orgType: "COMMUNITY",
      opportunitiesEnabled: true,
    });

    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.error!.status).toBe(404);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("403s a non-member BEFORE consulting the flag (flag OFF org → still 403, not 404_disabled)", async () => {
    // Proves the flag is NOT leaked to a non-member: even a disabled community
    // returns the same 403 a non-member of an enabled community would get.
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "COMMUNITY",
      opportunitiesEnabled: false,
    });
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.error!.status).toBe(403);
  });

  it("403s a member of community B requesting community A (cross-tenant)", async () => {
    // Acting user is a member of B, not A → no membership row for (A, member).
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.error!.status).toBe(403);
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: COMMUNITY_A, creatorId: MEMBER } },
      select: { creatorId: true },
    });
  });

  // T10 (CJ-7): an active impersonation is bound to its own community. A leader
  // of A "viewing as" a member shared with B must not reach B's opportunities.
  it("T10: while impersonating (leaderId=A), a request to community B → 404 BEFORE any org/membership lookup", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      impersonating: true,
      leaderId: "community-a", // the impersonation is bound to A
      error: null,
    });

    const res = await requireCommunityMemberForOpportunities("community-b");

    expect(res.error!.status).toBe(404);
    // The reconcile short-circuits ahead of the org existence read — leaks nothing.
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("T10: while impersonating (leaderId=A), the member's OWN-community (A) access still works", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      impersonating: true,
      leaderId: COMMUNITY_A, // === the accessed community
      error: null,
    });
    // org + membership defaults from beforeEach admit the member.

    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.error).toBeNull();
    expect(res.memberId).toBe(MEMBER);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalled();
  });

  it("T10: a NON-impersonated member is never reconciled (leaderId ignored)", async () => {
    // impersonating=false → the reconcile branch is skipped even if leaderId is
    // stale; a real member of A reading A is admitted as before.
    seedActing(MEMBER); // impersonating:false
    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);
    expect(res.error).toBeNull();
  });

  it("404s `opportunities_disabled` for a MEMBER when the flag is OFF (reached only past membership)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "COMMUNITY",
      opportunitiesEnabled: false,
    });
    // membership IS present (default) → the flag check is now reachable.

    const res = await requireCommunityMemberForOpportunities(COMMUNITY_A);

    expect(res.memberId).toBeNull();
    expect(res.error!.status).toBe(404);
    // membership WAS consulted (a member, unlike the non-member 403 case).
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalled();
  });
});
