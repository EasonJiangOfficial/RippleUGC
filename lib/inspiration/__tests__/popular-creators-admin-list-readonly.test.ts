/**
 * Bug #120: `listCreatorsForAdmin` (the service backing GET
 * /api/admin/inspiration/popular) used to end with a call to
 * `persistDerivedBrandCampaignAssignments`, which WROTE `popularCampaignId`
 * (and sometimes `popularNicheId`) whenever the derived campaign disagreed
 * with what was already persisted — including when an admin had manually
 * assigned a DIFFERENT campaign. Loading the admin page (a GET) could
 * therefore silently revert a human's explicit choice.
 *
 * This file proves the fixed contract:
 *   - a GET never reaches Prisma's `update` — not merely that the returned
 *     value "looks right", but that no write is even attempted
 *   - a manually-assigned popularCampaignId that disagrees with the derived
 *     campaign survives a read completely untouched
 *
 * Prisma and the derivation helpers are fully mocked, following the house
 * pattern in popular-creators-add.test.ts / popular-creators-campaign.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  creators: new Map<
    string,
    {
      id: string;
      platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
      username: string;
      displayName: string | null;
      followerCount: number | null;
      isPopular: boolean;
      popularNicheId: string | null;
      popularCampaignId: string | null;
      popularRank: number;
      lastScrapedAt: Date | null;
      scrapeError: string | null;
      source: string;
      autoActive: boolean;
      excludedByAdmin: boolean;
      promotedByAdmin: boolean;
      maxVideoViews: number;
      videos: number;
    }
  >(),
  // campaignId → whether its brand is a COMMUNITY org (read-only lookup).
  campaignOrgTypes: new Map<string, string | null>(),
}));

/** What deriveInspirationCampaignsForCreators should report per creator id. */
const derivedCampaignById = vi.hoisted(
  () =>
    new Map<
      string,
      { campaignId: string; campaignName: string; fromOpenMembership: boolean }
    >(),
);

vi.mock("@/lib/campaign/niche-stamp", () => ({
  deriveInspirationNichesForCreators: vi.fn(async () => new Map()),
  // Only exercised by the OLD (pre-#120-fix) write-on-read code path
  // (persistDerivedBrandCampaignAssignments); the fixed listCreatorsForAdmin
  // never calls it. Present so a run against the unfixed code produces a
  // real assertion failure (updateSpy WAS called) instead of a mock-shape
  // crash.
  resolveCampaignNicheId: vi.fn(async () => "niche-derived"),
  deriveInspirationCampaignsForCreators: vi.fn(async (ids: string[]) => {
    const out = new Map<
      string,
      { campaignId: string; campaignName: string; fromOpenMembership: boolean }
    >();
    for (const id of ids) {
      const d = derivedCampaignById.get(id);
      if (d) out.set(id, d);
    }
    return out;
  }),
}));

const updateSpy = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findMany: vi.fn(async () =>
        [...store.creators.values()].map((c) => ({
          id: c.id,
          platform: c.platform,
          username: c.username,
          displayName: c.displayName,
          followerCount: c.followerCount,
          isPopular: c.isPopular,
          popularNicheId: c.popularNicheId,
          popularCampaignId: c.popularCampaignId,
          popularRank: c.popularRank,
          lastScrapedAt: c.lastScrapedAt,
          scrapeError: c.scrapeError,
          source: c.source,
          autoActive: c.autoActive,
          excludedByAdmin: c.excludedByAdmin,
          promotedByAdmin: c.promotedByAdmin,
          maxVideoViews: c.maxVideoViews,
          _count: { videos: c.videos },
        })),
      ),
      // The load-bearing assertion for bug #120: a GET must NEVER call this.
      update: updateSpy,
    },
    campaign: {
      findMany: vi.fn(async ({ where }: any) => {
        const ids: string[] = where?.id?.in ?? [];
        return ids.map((id) => ({
          id,
          brand: { orgType: store.campaignOrgTypes.get(id) ?? null },
        }));
      }),
    },
  },
}));

vi.mock("@/lib/brand-inspiration", () => ({
  syncInspirationForAssignedCampaign: vi.fn(async () => undefined),
}));

import { listCreatorsForAdmin } from "@/lib/inspiration/popular-creators";

beforeEach(() => {
  store.creators.clear();
  store.campaignOrgTypes.clear();
  derivedCampaignById.clear();
  updateSpy.mockClear();
});

function seedCreator(overrides: Partial<Parameters<typeof store.creators.set>[1]> = {}) {
  const row = {
    id: "creator-1",
    platform: "INSTAGRAM" as const,
    username: "testcreator",
    displayName: null,
    followerCount: 1000,
    isPopular: true,
    popularNicheId: "niche-fitness",
    popularCampaignId: "camp-manual",
    popularRank: 0,
    lastScrapedAt: null,
    scrapeError: null,
    source: "ADMIN",
    autoActive: true,
    excludedByAdmin: false,
    promotedByAdmin: true,
    maxVideoViews: 25_000,
    videos: 3,
    ...overrides,
  };
  store.creators.set(row.id, row);
  return row;
}

describe("listCreatorsForAdmin — a GET never writes (bug #120)", () => {
  it("never calls prisma.publicCreator.update, even when the derived campaign disagrees with the persisted one", async () => {
    seedCreator({ popularCampaignId: "camp-manual" });
    derivedCampaignById.set("creator-1", {
      campaignId: "camp-derived",
      campaignName: "Derived Campaign",
      fromOpenMembership: true,
    });

    await listCreatorsForAdmin();

    // The load-bearing proof: not "the value still looks manual" (which a
    // vacuous test could pass by accident) but that Prisma's write path was
    // never invoked at all — a real GET performs zero writes.
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("returns the PERSISTED popularCampaignId, not the derived one, when they disagree (manual assignment wins)", async () => {
    seedCreator({ popularCampaignId: "camp-manual", popularNicheId: "niche-manual" });
    derivedCampaignById.set("creator-1", {
      campaignId: "camp-derived",
      campaignName: "Derived Campaign",
      fromOpenMembership: true,
    });

    const result = await listCreatorsForAdmin();

    expect(result).toHaveLength(1);
    expect(result[0].popularCampaignId).toBe("camp-manual");
    expect(result[0].popularNicheId).toBe("niche-manual");
    // The derived campaign is still surfaced for DISPLAY (the blue "Campaign:
    // X" chip / dropdown hint) — it just never overwrites the persisted one.
    expect(result[0].derivedCampaignId).toBe("camp-derived");

    // Belt-and-suspenders: the underlying store was never mutated either.
    expect(store.creators.get("creator-1")!.popularCampaignId).toBe(
      "camp-manual",
    );
  });

  it("REGRESSION GUARD — removing the guard would make this fail: with NO manual assignment (popularCampaignId null), the derived campaign is still only a display suggestion, not a write", async () => {
    seedCreator({ popularCampaignId: null, popularNicheId: null });
    derivedCampaignById.set("creator-1", {
      campaignId: "camp-derived",
      campaignName: "Derived Campaign",
      fromOpenMembership: true,
    });

    const result = await listCreatorsForAdmin();

    expect(result[0].popularCampaignId).toBeNull();
    expect(result[0].derivedCampaignId).toBe("camp-derived");
    expect(updateSpy).not.toHaveBeenCalled();
    expect(store.creators.get("creator-1")!.popularCampaignId).toBeNull();
  });
});
