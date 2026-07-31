/**
 * Tests for `setCreatorPopular`'s campaign-provenance persistence
 * (`PublicCreator.popularCampaignId`).
 *
 * Bug fixed here: Admin → Inspiration → Popular Creators → "Assign to
 * campaign…" showed a success toast but never persisted the binding, so the
 * campaign <select> reset to the placeholder on the next render. The niche
 * WAS derived and saved correctly (popularNicheId) — only the campaign
 * itself was never recorded, so the UI had nothing to bind the dropdown to.
 *
 * Prisma is fully mocked; we exercise the service in isolation, following
 * the house pattern in popular-creators-add.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/brand-inspiration", () => ({
  syncInspirationForAssignedCampaign: vi.fn(async () => undefined),
}));

const store = vi.hoisted(() => ({
  creators: new Map<
    string,
    {
      id: string;
      username: string;
      platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
      isPopular: boolean;
      popularNicheId: string | null;
      popularCampaignId: string | null;
      popularRank: number;
    }
  >(),
  niches: new Map<string, { id: string }>(),
  campaigns: new Map<
    string,
    { id: string; nicheId: string | null; masterCampaignId: string | null }
  >(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: vi.fn(async ({ where }: any) => {
        const row = store.creators.get(where.id);
        if (!row) return null;
        // popularNicheId is load-bearing for the campaign-assign fill-if-null
        // guard in setCreatorPopular — a manual niche must survive.
        return { id: row.id, popularNicheId: row.popularNicheId };
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = store.creators.get(where.id)!;
        // Mirror real Prisma semantics: a key present with value `undefined`
        // is OMITTED from the update (column left unchanged), unlike `null`
        // which explicitly nulls it. A plain Object.assign would instead
        // stomp the field with the literal `undefined`, which would make the
        // popularRank-preservation tests below pass for the wrong reason (or
        // fail outright) — this loop is what actually exercises the
        // `?? undefined` omission the service relies on.
        for (const [key, value] of Object.entries(data)) {
          if (value !== undefined) (row as Record<string, unknown>)[key] = value;
        }
        return row;
      }),
    },
    niche: {
      findUnique: vi.fn(async ({ where }: any) =>
        store.niches.has(where.id) ? { id: where.id } : null,
      ),
    },
    campaign: {
      findUnique: vi.fn(async ({ where }: any) =>
        store.campaigns.get(where.id) ?? null,
      ),
    },
  },
}));

import {
  setCreatorPopular,
  removeCreatorFromInspiration,
} from "@/lib/inspiration/popular-creators";

beforeEach(() => {
  store.creators.clear();
  store.niches.clear();
  store.campaigns.clear();
  store.niches.set("niche-fitness", { id: "niche-fitness" });
  store.creators.set("creator-1", {
    id: "creator-1",
    username: "testcreator",
    platform: "INSTAGRAM",
    isPopular: false,
    popularNicheId: null,
    popularCampaignId: null,
    popularRank: 0,
  });
});

describe("setCreatorPopular — popularCampaignId persistence", () => {
  it("persists popularCampaignId alongside the derived niche when isPopular:true + campaignId", async () => {
    store.campaigns.set("camp-1", {
      id: "camp-1",
      nicheId: "niche-fitness",
      masterCampaignId: null,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      campaignId: "camp-1",
    });

    expect(result.popularCampaignId).toBe("camp-1");
    expect(result.popularNicheId).toBe("niche-fitness");
    expect(result.isPopular).toBe(true);
  });

  it("clears popularCampaignId when isPopular:true + campaignId:null keeps the niche (admin unassign)", async () => {
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: "camp-old",
      popularRank: 0,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      campaignId: null,
      popularNicheId: "niche-fitness",
    });

    expect(result.popularCampaignId).toBeNull();
    expect(result.popularNicheId).toBe("niche-fitness");
    expect(result.isPopular).toBe(true);
  });

  it("clears popularCampaignId when isPopular:true is set via a direct popularNicheId (manual niche pick, no campaignId)", async () => {
    // Seed a prior campaign assignment — the manual niche pick must clear it,
    // since a hand-picked niche is no longer backed by any campaign.
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: "camp-old",
      popularRank: 0,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      popularNicheId: "niche-fitness",
    });

    expect(result.popularCampaignId).toBeNull();
    expect(result.popularNicheId).toBe("niche-fitness");
  });

  it("clears popularCampaignId (alongside niche/rank) when isPopular:false", async () => {
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: "camp-1",
      popularRank: 2,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: false,
    });

    expect(result.popularCampaignId).toBeNull();
    expect(result.popularNicheId).toBeNull();
    expect(result.popularRank).toBe(0);
  });

  it("does not set popularCampaignId when the campaign resolves via its master's niche", async () => {
    store.campaigns.set("master-1", {
      id: "master-1",
      nicheId: "niche-fitness",
      masterCampaignId: null,
    });
    store.campaigns.set("replica-1", {
      id: "replica-1",
      nicheId: null,
      masterCampaignId: "master-1",
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      campaignId: "replica-1",
    });

    // The campaign itself (replica-1) is what's persisted for provenance —
    // even though its niche was resolved via the master.
    expect(result.popularCampaignId).toBe("replica-1");
    expect(result.popularNicheId).toBe("niche-fitness");
  });
});

describe("setCreatorPopular — campaign assign preserves a manual niche (bug #112)", () => {
  // Owner 2026-07-28 (#1151) briefly made campaign-assign overwrite
  // popularNicheId unconditionally, which clobbered a niche the admin had
  // picked by hand via the per-row "Assign to campaign…" select — reported
  // as bug #112. Restored here as fill-if-null, matching #1144's original
  // fix and the SAME hasManuallySetNiche predicate the bulk-assign
  // classifier (AdminInspirationTab.tsx) now shares.

  it("campaign-assign PRESERVES a manually-set niche instead of overwriting it with the campaign's niche", async () => {
    store.niches.set("niche-beauty", { id: "niche-beauty" });
    store.campaigns.set("camp-food", {
      id: "camp-food",
      nicheId: "niche-fitness",
      masterCampaignId: null,
    });
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-beauty",
      popularCampaignId: null,
      popularRank: 0,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      campaignId: "camp-food",
    });

    // The manual niche (niche-beauty) survives — NOT niche-fitness (the
    // campaign's own niche). Campaign provenance is still recorded.
    expect(result.popularNicheId).toBe("niche-beauty");
    expect(result.popularCampaignId).toBe("camp-food");
    expect(result.isPopular).toBe(true);

    // Non-vacuity: prove the write actually reached Prisma with the
    // preserved niche, not merely that the in-memory return value looks
    // right — read the row back out of the fake store directly.
    expect(store.creators.get("creator-1")!.popularNicheId).toBe(
      "niche-beauty",
    );
  });

  it("campaign-assign derives niche when popularNicheId was null", async () => {
    store.campaigns.set("camp-food", {
      id: "camp-food",
      nicheId: "niche-fitness",
      masterCampaignId: null,
    });
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: null,
      popularCampaignId: null,
      popularRank: 0,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      campaignId: "camp-food",
    });

    expect(result.popularNicheId).toBe("niche-fitness");
    expect(result.popularCampaignId).toBe("camp-food");
  });

  it("campaign-assign rejects a niche-less campaign when the creator has no niche of its own either", async () => {
    store.campaigns.set("camp-nicheless", {
      id: "camp-nicheless",
      nicheId: null,
      masterCampaignId: null,
    });
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: null,
      popularCampaignId: null,
      popularRank: 0,
    });

    await expect(
      setCreatorPopular({
        creatorId: "creator-1",
        isPopular: true,
        campaignId: "camp-nicheless",
      }),
    ).rejects.toThrow(/no niche yet/i);
  });

  it("campaign-assign to a niche-less campaign SUCCEEDS when the creator already has a manual niche (fill-if-null rescues it)", async () => {
    store.campaigns.set("camp-nicheless", {
      id: "camp-nicheless",
      nicheId: null,
      masterCampaignId: null,
    });
    store.niches.set("niche-beauty", { id: "niche-beauty" });
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-beauty",
      popularCampaignId: null,
      popularRank: 0,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      campaignId: "camp-nicheless",
    });

    // The manual niche is what makes this assignable at all — the campaign
    // itself has none. Previously (pre-#112 fix) this rejected outright,
    // because the old code always tried to resolve the niche FROM the
    // campaign, ignoring an existing manual pick.
    expect(result.popularNicheId).toBe("niche-beauty");
    expect(result.popularCampaignId).toBe("camp-nicheless");
  });
});

describe("setCreatorPopular — popularRank preservation", () => {
  // Bug fixed here: the isPopular:true branch used to write
  // `popularRank: input.popularRank ?? 0` unconditionally, so ANY PATCH that
  // didn't explicitly send a rank (which is every PATCH the admin UI actually
  // sends — the manual niche pick and the "Assign to campaign…" shortcut both
  // omit popularRank) silently reset a curated nonzero rank back to 0.

  it("niche-only PATCH (manual niche pick) on an already-popular creator with a curated rank leaves the rank untouched", async () => {
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: null,
      popularRank: 5,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      popularNicheId: "niche-fitness",
    });

    expect(result.popularRank).toBe(5);
  });

  it("campaign-assign PATCH on an already-popular creator with a curated rank leaves the rank untouched", async () => {
    store.campaigns.set("camp-1", {
      id: "camp-1",
      nicheId: "niche-fitness",
      masterCampaignId: null,
    });
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: null,
      popularRank: 5,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      campaignId: "camp-1",
    });

    expect(result.popularRank).toBe(5);
  });

  it("an explicit popularRank in the input still wins over the existing rank", async () => {
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: null,
      popularRank: 5,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularRank: 9,
    });

    expect(result.popularRank).toBe(9);
  });

  it("un-popularizing still zeroes the rank (isPopular:false always wins, no preservation)", async () => {
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: null,
      popularRank: 5,
    });

    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: false,
    });

    expect(result.popularRank).toBe(0);
  });

  it("re-popularizing without a rank after an un-popularize does not resurrect the old curated rank (fresh popularization gets 0, not 5)", async () => {
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: null,
      popularRank: 5,
    });

    // Un-popularize — the isPopular:false branch unconditionally zeroes the
    // rank (unaffected by this fix), so nothing stale survives to preserve.
    await setCreatorPopular({ creatorId: "creator-1", isPopular: false });
    expect(store.creators.get("creator-1")!.popularRank).toBe(0);

    // Re-popularize with a manual niche pick, still no rank in the input.
    const result = await setCreatorPopular({
      creatorId: "creator-1",
      isPopular: true,
      popularNicheId: "niche-fitness",
    });

    expect(result.popularRank).toBe(0);
  });
});

describe("removeCreatorFromInspiration — popularCampaignId clears on the real isPopular:false path", () => {
  // Repair round 1 (verifier-confirmed): the product's actual "turn off
  // popular" path is this DELETE-backed removal (the trash button, and the
  // Popular checkbox's uncheck handler), NOT setCreatorPopular({isPopular:
  // false}) directly. It must clear popularCampaignId too, or a creator
  // previously assigned to a campaign keeps a stale campaign id after being
  // removed from the inspiration list.
  it("clears popularCampaignId alongside isPopular/popularNicheId/popularRank", async () => {
    store.creators.set("creator-1", {
      id: "creator-1",
      username: "testcreator",
      platform: "INSTAGRAM",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: "camp-1",
      popularRank: 3,
    });

    await removeCreatorFromInspiration({ creatorId: "creator-1" });

    const row = store.creators.get("creator-1")!;
    expect(row.popularCampaignId).toBeNull();
    expect(row.isPopular).toBe(false);
    expect(row.popularNicheId).toBeNull();
    expect(row.popularRank).toBe(0);
  });
});
