/**
 * requireCommunityMember — impersonation cross-community scope (VIEW-AS wave B /
 * B4). Consumers: course lessons play/progress, member course, member roadmap,
 * roadmap step check. Under "View as" the acting id is the impersonated member M,
 * so a BrandMembership(brandId=community, creatorId=M) check ALONE would unlock
 * the course/roadmap of ANY community M belongs to. The guard binds access to the
 * CLAIM ORG (scopeOrgId): the requested community must BE that org, else 403 — and
 * the membership lookup for a foreign community must never run.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    brandMembership: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { requireCommunityMember } from "@/lib/community/member-access";

const MEMBER = "member-M";
const COMMUNITY_A = "community-A";
const COMMUNITY_B = "community-B";
const JOINED = new Date("2026-01-01T00:00:00Z");

function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ joinedAt: JOINED });
});

describe("requireCommunityMember — impersonation cross-community scope", () => {
  it("403s a leader (bound to community A) viewing M for community B — membership never checked", async () => {
    viewingAs(COMMUNITY_A);

    const result = await requireCommunityMember(COMMUNITY_B);
    expect(result.memberId).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("resolves the member when the requested community IS the bound org", async () => {
    viewingAs(COMMUNITY_A);

    const result = await requireCommunityMember(COMMUNITY_A);
    expect(result.error).toBeNull();
    expect(result.memberId).toBe(MEMBER);
    expect(result.joinedAt).toEqual(JOINED);
  });

  it("403s (non-member) when the community IS the bound org but M has no membership row", async () => {
    viewingAs(COMMUNITY_A);
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);

    const result = await requireCommunityMember(COMMUNITY_A);
    expect(result.memberId).toBeNull();
    expect(result.error!.status).toBe(403);
  });

  it("self-session (not impersonating) is byte-identical: community B still resolves via membership", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const result = await requireCommunityMember(COMMUNITY_B);
    expect(result.error).toBeNull();
    expect(result.memberId).toBe(MEMBER);
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalled();
  });

  it("401s an unauthenticated caller (resolveActingUserId error)", async () => {
    const { NextResponse } = await import("next/server");
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: null,
      sessionUserId: null,
      scopeOrgId: null,
      impersonating: false,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const result = await requireCommunityMember(COMMUNITY_A);
    expect(result.memberId).toBeNull();
    expect(result.error!.status).toBe(401);
  });
});
