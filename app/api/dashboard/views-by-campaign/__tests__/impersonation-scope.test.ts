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
