/**
 * GET /api/dashboard/views-by-campaign — impersonation cross-tenant scope
 * (VIEW-AS wave B / B3).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. The chart groups EVERY PlatformPost on M's accounts by
 * campaign; under impersonation only campaigns owned by the bound org may appear
 * (uncategorized/campaignless posts dropped fail-closed). Real
 * scopeControlledCampaignIds runs against mocked Prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    platformPost: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    // `scopeAdmitsPersonalCampaigns` reads the bound org's orgType. Absent, it
    // fails closed to BRAND rules — which is why every case below the first
    // describe block behaves as a brand View-as.
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/dashboard/views-by-campaign/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

function req() {
  return new NextRequest("http://localhost/api/dashboard/views-by-campaign");
}

function posts() {
  const today = new Date();
  return [
    { viewCount: 100, postedAt: today, connectedAccount: { campaign: { id: "campA", name: "Camp A", color: "#111" } } },
    { viewCount: 999, postedAt: today, connectedAccount: { campaign: { id: "campB", name: "Camp B", color: "#222" } } },
    { viewCount: 42, postedAt: today, connectedAccount: { campaign: null } },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: the bound org is a BRAND, so campaignless rows stay fail-closed.
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mocks.prisma.platformPost.findMany.mockResolvedValue(posts());
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve((args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean)),
  );
});

describe("GET /api/dashboard/views-by-campaign — impersonation tenant scope", () => {
  it("includes ONLY the bound-org campaign (org B + uncategorized excluded)", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: ORG_A,
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual(["campA"]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("999"); // org B views excluded
    expect(serialized).not.toContain("Camp B");
    expect(serialized).not.toContain("uncategorized");
  });

  it("returns NO campaigns when none of M's posts belong to the bound org", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: "brand-UNRELATED",
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();
    expect(body.campaigns).toEqual([]);
  });

  it("self-session (not impersonating) is byte-identical: all campaigns incl. uncategorized, no scope resolver", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();
    const ids = body.campaigns.map((c: { id: string }) => c.id).sort();
    expect(ids).toEqual(["campA", "campB", "uncategorized"]);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });
});

/**
 * ── THE PARITY RULE (owner, 2026-08-24) ─────────────────────────────────────
 * *"org when impersonating should see everything thats the same except for
 * other communities for brand sponsored campaigns, but everythng else should be
 * the same"*.
 *
 * So an "Uncategorized" post — one on an account attached to NO campaign —
 * cannot be another organisation's brand-sponsored campaign, and must not be
 * hidden. It used to be dropped unconditionally here, which is why the
 * "Uncategorized" series vanished from a leader's copy of this chart while the
 * creator's own copy showed it.
 *
 * The org boundary is UNCHANGED and is re-asserted in every case below: org B's
 * campaign never appears, whatever the bound org's type.
 */
describe("GET /api/dashboard/views-by-campaign — COMMUNITY View-as includes Uncategorized", () => {
  const COMMUNITY_A = "community-A";

  const asCommunityLeader = () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: COMMUNITY_A,
      impersonating: true,
      error: null,
    });
  };

  it("shows the Uncategorized bucket, and STILL excludes org B", async () => {
    asCommunityLeader();
    TENANT.campA = {
      id: "campA",
      userId: MEMBER,
      brandId: COMMUNITY_A,
      masterCampaignId: null,
    };

    const body = await (await GET(req())).json();

    const ids = body.campaigns.map((c: { id: string }) => c.id).sort();
    expect(ids).toEqual(["campA", "uncategorized"]);
    // CROSS-ORG NEGATIVE CONTROL — the widening did not touch the boundary.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("Camp B");
    expect(serialized).not.toContain("999");

    TENANT.campA = { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null };
  });

  it("CROSS-ORG: a community leader with NO owned campaign still sees ONLY Uncategorized, never org A or B", async () => {
    asCommunityLeader();

    const body = await (await GET(req())).json();

    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual([
      "uncategorized",
    ]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("Camp A");
    expect(serialized).not.toContain("Camp B");
  });
});
