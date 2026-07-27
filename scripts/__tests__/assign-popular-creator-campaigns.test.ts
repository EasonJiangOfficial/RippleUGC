/**
 * Campaign auto-assign planner
 * (scripts/assign-popular-creator-campaigns.ts).
 *
 * The script itself is dry-run-by-default and un-run; what is tested is the
 * PLAN, because every risk in this feature lives there:
 *
 *   - "if the campaign is availabe if it doesnt show up dont worry about it"
 *     -> a creator with no derivable campaign must be left completely alone,
 *        never guessed at.
 *   - "communities arent the same thing as campaigns" -> the association comes
 *     from CampaignRefreshLink only. There is no community lookup in the plan
 *     at all, which the "no links -> nothing" case pins.
 *   - a manually-picked niche must never be overwritten by a bulk backfill.
 *   - a campaign with no niche must still record the campaign (production has
 *     ZERO niche-bearing campaigns linked to popular creators, so refusing
 *     those would make the script a permanent no-op).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const derived = vi.hoisted(() => ({
  campaigns: new Map<string, { campaignId: string; campaignName: string }>(),
  niches: new Map<string, string | null>(),
}));

vi.mock("@/lib/campaign/niche-stamp", () => ({
  deriveInspirationCampaignsForCreators: vi.fn(async () => derived.campaigns),
  resolveCampaignNicheId: vi.fn(
    async (campaignId: string) => derived.niches.get(campaignId) ?? null,
  ),
}));

vi.mock("@prisma/client", () => ({
  PrismaClient: class {
    publicCreator = { findMany: vi.fn(), update: vi.fn() };
    $disconnect = vi.fn();
  },
}));

import { planCampaignAssignments } from "@/scripts/assign-popular-creator-campaigns";

interface Candidate {
  id: string;
  username: string;
  platform: string;
  popularNicheId: string | null;
}

/**
 * Campaign ids whose owning org is a COMMUNITY. Drives the `campaign.findMany`
 * stub below, which is how the planner classifies a target as a community
 * program (`brand.orgType === "COMMUNITY"` — the same test
 * lib/campaign-categories.ts `isCommunityCampaign` uses).
 */
const communityCampaignIds = new Set<string>();

function client(candidates: Candidate[]) {
  return {
    publicCreator: {
      findMany: vi.fn(async ({ where }: any) => {
        // Pin the SCOPE too — assigning a campaign to a creator that isn't on
        // the page would be invisible bookkeeping.
        expect(where).toMatchObject({ isPopular: true, popularCampaignId: null });
        return candidates;
      }),
    },
    campaign: {
      findMany: vi.fn(async ({ where }: any) =>
        (where.id.in as string[]).map((id) => ({
          id,
          brand: communityCampaignIds.has(id)
            ? { orgType: "COMMUNITY" }
            : { orgType: "BRAND" },
        })),
      ),
    },
  } as any;
}

beforeEach(() => {
  derived.campaigns = new Map();
  derived.niches = new Map();
  communityCampaignIds.clear();
  vi.clearAllMocks();
});

describe("planCampaignAssignments", () => {
  it("picks NOTHING when no campaign is derivable", async () => {
    const result = await planCampaignAssignments(
      client([
        { id: "c1", username: "alpha", platform: "INSTAGRAM", popularNicheId: null },
      ]),
    );

    expect(result.plans).toEqual([]);
    expect(result.noCampaign).toBe(1);
    expect(result.scanned).toBe(1);
  });

  it("plans an assignment when a campaign IS derivable", async () => {
    derived.campaigns.set("c1", {
      campaignId: "camp-1",
      campaignName: "Phrasly",
    });
    derived.niches.set("camp-1", "niche-ai");

    const result = await planCampaignAssignments(
      client([
        { id: "c1", username: "alpha", platform: "INSTAGRAM", popularNicheId: null },
      ]),
    );

    expect(result.plans).toEqual([
      {
        creatorId: "c1",
        username: "alpha",
        platform: "INSTAGRAM",
        campaignId: "camp-1",
        campaignName: "Phrasly",
        nicheId: "niche-ai",
        nicheAlreadySet: false,
        // A brand-owned campaign — the ordinary case. Communities are flagged
        // and skipped by default; see the dedicated test below.
        community: false,
      },
    ]);
    expect(result.noCampaign).toBe(0);
  });

  it("still records the campaign when it resolves to NO niche", async () => {
    // The production reality on 2026-07-26: not one campaign linked to a
    // popular creator has a niche. Refusing these would make the script a
    // permanent no-op, and the campaign column is provenance, not visibility.
    derived.campaigns.set("c1", {
      campaignId: "camp-1",
      campaignName: "Creator Catalyst UGC Program",
    });
    derived.niches.set("camp-1", null);

    const result = await planCampaignAssignments(
      client([
        { id: "c1", username: "alpha", platform: "INSTAGRAM", popularNicheId: null },
      ]),
    );

    expect(result.plans).toHaveLength(1);
    expect(result.plans[0].campaignId).toBe("camp-1");
    expect(result.plans[0].nicheId).toBeNull();
  });

  it("flags a hand-picked niche so the apply step never overwrites it", async () => {
    derived.campaigns.set("c1", {
      campaignId: "camp-1",
      campaignName: "Phrasly",
    });
    derived.niches.set("camp-1", "niche-ai");

    const result = await planCampaignAssignments(
      client([
        {
          id: "c1",
          username: "alpha",
          platform: "INSTAGRAM",
          popularNicheId: "niche-hand-picked",
        },
      ]),
    );

    expect(result.plans[0].nicheAlreadySet).toBe(true);
  });

  it("mixes assignable and unassignable creators without cross-contamination", async () => {
    derived.campaigns.set("has", { campaignId: "camp-1", campaignName: "Manus" });
    derived.niches.set("camp-1", null);

    const result = await planCampaignAssignments(
      client([
        { id: "has", username: "has", platform: "TIKTOK", popularNicheId: null },
        { id: "none", username: "none", platform: "TIKTOK", popularNicheId: null },
      ]),
    );

    expect(result.scanned).toBe(2);
    expect(result.plans.map((p) => p.creatorId)).toEqual(["has"]);
    expect(result.noCampaign).toBe(1);
  });

  it("resolves each campaign's niche once, however many creators share it", async () => {
    const { resolveCampaignNicheId } = await import("@/lib/campaign/niche-stamp");
    derived.campaigns.set("a", { campaignId: "camp-1", campaignName: "Manus" });
    derived.campaigns.set("b", { campaignId: "camp-1", campaignName: "Manus" });
    derived.niches.set("camp-1", "niche-ai");

    await planCampaignAssignments(
      client([
        { id: "a", username: "a", platform: "TIKTOK", popularNicheId: null },
        { id: "b", username: "b", platform: "TIKTOK", popularNicheId: null },
      ]),
    );

    expect(vi.mocked(resolveCampaignNicheId)).toHaveBeenCalledTimes(1);
  });

  /**
   * "communities arent the same thing as campaigns" (owner, 2026-07-26).
   *
   * The planner still PLANS a community-owned program — the caller needs to be
   * able to report it — but flags it, and `main()` drops flagged rows unless
   * --include-communities is passed. Measured on production: 14 of the 49
   * derivable assignments target one of the two community masters, and both
   * are non-joinable + niche-less, so the manual admin path would throw on
   * them and the dropdown cannot display them.
   */
  it("flags a community-owned program so the default run can skip it", async () => {
    derived.campaigns.set("c-brand", {
      campaignId: "camp-brand",
      campaignName: "Phrasly",
    });
    derived.campaigns.set("c-community", {
      campaignId: "camp-community",
      campaignName: "Creator Catalyst UGC Program",
    });
    communityCampaignIds.add("camp-community");

    const result = await planCampaignAssignments(
      client([
        {
          id: "c-brand",
          username: "brandy",
          platform: "TIKTOK",
          popularNicheId: null,
        },
        {
          id: "c-community",
          username: "communal",
          platform: "INSTAGRAM",
          popularNicheId: null,
        },
      ]),
    );

    const byId = new Map(result.plans.map((p) => [p.creatorId, p]));
    expect(byId.get("c-brand")!.community).toBe(false);
    expect(byId.get("c-community")!.community).toBe(true);
    // The brand campaign is unaffected — this must not become a blanket skip.
    expect(result.plans.filter((p) => !p.community)).toHaveLength(1);
  });
});
