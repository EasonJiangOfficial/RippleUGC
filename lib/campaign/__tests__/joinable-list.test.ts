/**
 * lib/campaign/joinable-list.ts — the open-deal list shared by the creator's
 * own picker and a coach's picker for a student. The creator card keeps its
 * exact pre-extraction shape; only the coach row carries the extra terms.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  campaign: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async (p: string) => `signed://${p}`) }));

import { listJoinableDeals, toCoachJoinableDeal, toJoinableCard } from "@/lib/campaign/joinable-list";

const master = {
  id: "m1",
  userId: "brand-1",
  brandId: "brand-1",
  isMaster: true,
  name: "Acme",
  description: null,
  color: "#111111",
  logo: null,
  paymentPerVideo: 25,
  basePayMinViews: 0,
  viewBonuses: null,
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  requiredPlatforms: [],
  defaultHashtags: "#acme",
  dailyVideos: 3,
  niche: { id: "n1", name: "Beauty" },
  brand: { brandName: "Acme Co", name: null, orgType: "BRAND" },
} as unknown as Parameters<typeof toJoinableCard>[0];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });
  mockPrisma.campaign.findMany.mockResolvedValue([]);
});

describe("joinable-list", () => {
  it("the creator card is the exact pre-extraction shape, in order (no coach-only field leaks)", async () => {
    expect(Object.keys(await toJoinableCard(master))).toEqual([
      "id",
      "name",
      "description",
      "color",
      "logoUrl",
      "brandLabel",
      "brandId",
      "niche",
      "paymentPerVideo",
      "basePayMinViews",
      "cpmRate",
      "cpmViewUnit",
      "cpmCapViews",
      "viewBonuses",
      "requiredPlatforms",
    ]);
  });

  it("the coach row: brandSponsored by the isBrandSponsoredCampaign rule, plus hashtags and posts per day", async () => {
    expect(await toCoachJoinableDeal(master)).toMatchObject({
      brandSponsored: true,
      brandLabel: "Acme Co",
      niche: "Beauty",
      defaultHashtags: "#acme",
      dailyVideos: 3,
    });
    const standalone = { ...master, brandId: null, brand: null } as typeof master;
    expect((await toCoachJoinableDeal(standalone)).brandSponsored).toBe(false);
  });

  it("onlyId narrows the open-master query to one id, through the same rules", async () => {
    await listJoinableDeals("creator-1", { onlyId: "m1" });
    expect(mockPrisma.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "m1", isJoinable: true, archivedAt: null, OR: [{ brandId: { not: null } }, { isMaster: true }] },
      }),
    );
  });

  it("a non-creator account gets nothing, and no deal query runs", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false });
    expect(await listJoinableDeals("brand-1")).toEqual([]);
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });
});
