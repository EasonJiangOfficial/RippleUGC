/**
 * GET /api/dashboard/posting-consistency — impersonation cross-tenant scope
 * (VIEW-AS wave B / B3).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. The heatmap aggregates EVERY PlatformPost on M's accounts;
 * under impersonation it must count only posts whose campaign is owned by the
 * bound org (campaignless posts dropped fail-closed). Real
 * scopeControlledCampaignIds runs against mocked Prisma; buildConsistencyResponse
 * runs REAL so the counts are canonical.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    platformPost: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    // Bound-org orgType, read by `scopeAdmitsPersonalCampaigns`. Absent it
    // fails closed to BRAND rules — which is what the cases below assume.
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/dashboard/posting-consistency/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

/** Three posts TODAY on DISTINCT platforms so per-day platform counts are visible. */
function rows() {
  const today = new Date();
  return [
    { postedAt: today, platform: "TIKTOK", connectedAccount: { campaignId: "campA" } },
    { postedAt: today, platform: "INSTAGRAM", connectedAccount: { campaignId: "campB" } },
    { postedAt: today, platform: "YOUTUBE", connectedAccount: { campaignId: null } },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mocks.prisma.platformPost.findMany.mockResolvedValue(rows());
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve((args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean)),
  );
});

describe("GET /api/dashboard/posting-consistency — impersonation tenant scope", () => {
  it("counts ONLY the bound-org campaign's posts (org B + campaignless excluded)", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: ORG_A,
      impersonating: true,
      error: null,
    });

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    // Only the org-A TIKTOK post survives → 1 platform-day.
    expect(body.totalPosts).toBe(1);
    expect(body.currentStreak).toBe(1);
  });

  it("returns ZERO when none of M's posts belong to the bound org", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: "brand-UNRELATED",
      impersonating: true,
      error: null,
    });

    const res = await GET();
    const body = await res.json();
    expect(body.totalPosts).toBe(0);
    expect(body.currentStreak).toBe(0);
  });

  it("self-session (not impersonating) is byte-identical: all 3 posts counted, no scope resolver", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET();
    const body = await res.json();
    // All 3 distinct platforms today → 3 platform-days.
    expect(body.totalPosts).toBe(3);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });
});

/**
 * PARITY under a COMMUNITY View-as (owner, 2026-08-24). The heatmap counted 121
 * posts and a 17-day best streak where the creator's own page showed 253 and 23,
 * because a post on a campaignless account was dropped. A campaignless post is
 * not another organisation's brand-sponsored campaign, so it must be counted.
 *
 * The org boundary is re-asserted here, not relaxed: org B's post stays out.
 */
describe("GET /api/dashboard/posting-consistency — COMMUNITY View-as counts campaignless posts", () => {
  const COMMUNITY_A = "community-A";

  it("counts the bound org's post AND the campaignless one, but NOT org B's", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    TENANT.campA = {
      id: "campA",
      userId: MEMBER,
      brandId: COMMUNITY_A,
      masterCampaignId: null,
    };
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: COMMUNITY_A,
      impersonating: true,
      error: null,
    });

    const body = await (await GET()).json();

    // Two of the three rows: campA (bound org) + the campaignless one.
    // CROSS-ORG NEGATIVE CONTROL: campB is the third and must never count.
    expect(body.totalPosts).toBe(2);

    TENANT.campA = { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null };
  });

  it("CROSS-ORG: a community leader owning NONE of M's campaigns counts ONLY the campaignless post", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: COMMUNITY_A,
      impersonating: true,
      error: null,
    });

    const body = await (await GET()).json();

    // Neither campA (org A) nor campB (org B) is theirs — one row survives.
    expect(body.totalPosts).toBe(1);
  });
});
