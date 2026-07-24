/**
 * Lifecycle sync tests for lib/brand-inspiration.ts.
 *
 * Uses the shared in-memory Prisma store (helpers/brand-inspiration-store)
 * so every call observes the updates of the previous one — exercises the full
 * bidirectional sync / removal flow for any brand-creator pair under the
 * campaign-scoped rules (accounts must be attached to / posting for a
 * campaign in the group to qualify).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", async () => {
  const m = await import("./helpers/brand-inspiration-store");
  return { prisma: m.createPrismaMock(m.getStore()) };
});

vi.mock("@/lib/refresh/targets", async () => {
  const m = await import("./helpers/brand-inspiration-store");
  return m.createTargetsMock(m.getStore());
});

vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampInspirationCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

import {
  getStore,
  resetStore,
  addCampaign,
  addMembership,
  addAccount,
  addPublicCreator,
  addRefreshLink,
  linksForCampaign,
  linkUsernames,
} from "./helpers/brand-inspiration-store";
import {
  syncBrandInspirationForCreator,
  removeCreatorFromBrandInspiration,
  clearBrandInspirationForCreator,
  reconcileAllBrandInspirations,
} from "@/lib/brand-inspiration";

const store = getStore();

function inspirationCount(campaignId: string): number {
  return linksForCampaign(store, campaignId).length;
}

beforeEach(() => resetStore(store));

describe("syncBrandInspirationForCreator", () => {
  it("is bidirectional and idempotent for any brand-creator pair", async () => {
    const brand = "brand-X";
    const alice = "creator-alice";
    const bob = "creator-bob";
    const carol = "creator-carol";

    // Each creator has their own campaign under this brand, with their
    // campaign accounts attached to it.
    addCampaign(store, { id: "camp-alice", userId: alice, brandId: brand });
    addCampaign(store, { id: "camp-bob", userId: bob, brandId: brand });
    addCampaign(store, { id: "camp-carol", userId: carol, brandId: brand });

    addMembership(store, brand, alice);
    addMembership(store, brand, bob);
    addMembership(store, brand, carol);

    addAccount(store, { userId: alice, platform: "INSTAGRAM", username: "alice_ig", campaignId: "camp-alice" });
    addAccount(store, { userId: alice, platform: "TIKTOK", username: "alice_tt", campaignId: "camp-alice" });
    addAccount(store, { userId: bob, platform: "INSTAGRAM", username: "bob_ig", campaignId: "camp-bob" });
    addAccount(store, { userId: carol, platform: "TIKTOK", username: "carol_tt", campaignId: "camp-carol" });

    await syncBrandInspirationForCreator(brand, alice);

    // Alice's campaign should have 2 inspiration sources (bob_ig, carol_tt)
    expect(linkUsernames(store, "camp-alice")).toEqual(["bob_ig", "carol_tt"]);
    // The sync heals the whole campaign group: bob and carol each see
    // alice's campaign accounts too — but only ONE of them (most-viral-
    // account-per-creator selection, owner ruling 2026-07-23): alice
    // contributes TWO qualifying accounts (alice_ig, alice_tt), and with no
    // scrape data for either, the stable tie-break keeps the FIRST one
    // (alice_ig) rather than syncing both.
    expect(linkUsernames(store, "camp-bob")).toEqual(["alice_ig", "carol_tt"]);
    expect(linkUsernames(store, "camp-carol")).toEqual(["alice_ig", "bob_ig"]);

    // Calling again is a no-op (idempotent)
    const beforeCount = store.refreshLinks.size;
    await syncBrandInspirationForCreator(brand, alice);
    expect(store.refreshLinks.size).toBe(beforeCount);
  });

  it("is a no-op when brand has no other members", async () => {
    addCampaign(store, { id: "camp-solo", userId: "solo", brandId: "brand-solo" });
    addMembership(store, "brand-solo", "solo");
    addAccount(store, { userId: "solo", platform: "INSTAGRAM", username: "solo_ig", campaignId: "camp-solo" });

    await syncBrandInspirationForCreator("brand-solo", "solo");

    expect(store.refreshLinks.size).toBe(0);
  });

  it("skips disconnected accounts", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-z" });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: "brand-z" });
    addMembership(store, "brand-z", "a");
    addMembership(store, "brand-z", "b");
    addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: "camp-a" });
    addAccount(store, { userId: "b", platform: "INSTAGRAM", username: "b_ig_live", campaignId: "camp-b" });
    addAccount(store, {
      userId: "b",
      platform: "TIKTOK",
      username: "b_tt_old",
      campaignId: "camp-b",
      disconnectedAt: new Date(),
    });

    await syncBrandInspirationForCreator("brand-z", "a");

    expect(linkUsernames(store, "camp-a")).toEqual(["b_ig_live"]);
  });

  it("does nothing if the creator is not in the brand", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-z" });
    addMembership(store, "brand-z", "a");
    addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: "camp-a" });

    // "stranger" isn't in the brand — should be a no-op
    await syncBrandInspirationForCreator("brand-z", "stranger");

    expect(store.refreshLinks.size).toBe(0);
  });
});

describe("removeCreatorFromBrandInspiration", () => {
  it("removes only the scoped account from siblings", async () => {
    const brand = "brand-K";
    // A brand campaign owned by someone other than "a" — the function needs
    // at least one such campaign to know camp-b is in scope for removal.
    addCampaign(store, { id: "camp-b", userId: "b", brandId: brand });
    // removeCreatorFromBrandInspiration's `scope` path is orthogonal to the
    // sync's most-viral-account-per-creator selection (owner ruling
    // 2026-07-23) — it deletes by (platform, username) directly and never
    // calls the sync's account-selection helpers. Seed both of "a"'s
    // CAMPAIGN links straight into the store (as if an earlier sync, or a
    // legacy pre-selection sync, had linked both) so this test verifies the
    // scoped-delete behavior in isolation.
    const igPc = addPublicCreator(store, "INSTAGRAM", "a_ig");
    const ttPc = addPublicCreator(store, "TIKTOK", "a_tt");
    addRefreshLink(store, {
      campaignId: "camp-b",
      publicCreatorId: igPc.id,
      platform: "INSTAGRAM",
      username: "a_ig",
      origin: "CAMPAIGN",
    });
    addRefreshLink(store, {
      campaignId: "camp-b",
      publicCreatorId: ttPc.id,
      platform: "TIKTOK",
      username: "a_tt",
      origin: "CAMPAIGN",
    });
    expect(linkUsernames(store, "camp-b")).toEqual(["a_ig", "a_tt"]);

    // Scoped removal: only a_ig
    await removeCreatorFromBrandInspiration(brand, "a", {
      platform: "INSTAGRAM",
      username: "a_ig",
    });

    expect(linkUsernames(store, "camp-b")).toEqual(["a_tt"]);
  });

  it("removes all accounts when scope is omitted", async () => {
    const brand = "brand-K";
    addCampaign(store, { id: "camp-a", userId: "a", brandId: brand });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: brand });
    addMembership(store, brand, "a");
    addMembership(store, brand, "b");
    addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: "camp-a" });
    addAccount(store, { userId: "a", platform: "TIKTOK", username: "a_tt", campaignId: "camp-a" });
    addAccount(store, { userId: "b", platform: "INSTAGRAM", username: "b_ig", campaignId: "camp-b" });

    await syncBrandInspirationForCreator(brand, "a");
    // "a" has two qualifying accounts (a_ig, a_tt) but the sync now keeps
    // only the most viral one (a_ig wins the no-signal tie-break) — see
    // "is bidirectional and idempotent for any brand-creator pair" above.
    expect(inspirationCount("camp-b")).toBe(1);

    await removeCreatorFromBrandInspiration(brand, "a");
    expect(inspirationCount("camp-b")).toBe(0);
  });

  it("never removes manually-added rows for the same handle", async () => {
    const brand = "brand-K";
    addCampaign(store, { id: "camp-a", userId: "a", brandId: brand });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: brand });
    addMembership(store, brand, "a");
    addMembership(store, brand, "b");
    addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: "camp-a" });
    // b manually tracks a_ig as a competitor (origin MANUAL).
    const pc = addPublicCreator(store, "INSTAGRAM", "a_ig");
    addRefreshLink(store, {
      campaignId: "camp-b",
      publicCreatorId: pc.id,
      platform: "INSTAGRAM",
      username: "a_ig",
      origin: "MANUAL",
    });

    await removeCreatorFromBrandInspiration(brand, "a");

    const rows = linksForCampaign(store, "camp-b");
    expect(rows).toHaveLength(1);
    expect(rows[0].origin).toBe("MANUAL");
  });

  it("is a safe no-op when no rows exist", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-K" });
    addMembership(store, "brand-K", "a");

    await expect(
      removeCreatorFromBrandInspiration("brand-K", "a"),
    ).resolves.toBeUndefined();
  });
});

describe("clearBrandInspirationForCreator", () => {
  it("removes sync rows from THIS creator's campaign but not vice versa", async () => {
    const brand = "brand-M";
    addCampaign(store, { id: "camp-a", userId: "a", brandId: brand });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: brand });
    addMembership(store, brand, "a");
    addMembership(store, brand, "b");
    addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: "camp-a" });
    addAccount(store, { userId: "b", platform: "INSTAGRAM", username: "b_ig", campaignId: "camp-b" });

    await syncBrandInspirationForCreator(brand, "a");
    expect(inspirationCount("camp-a")).toBe(1); // b_ig in a's campaign
    expect(inspirationCount("camp-b")).toBe(1); // a_ig in b's campaign

    await clearBrandInspirationForCreator(brand, "a");

    // a's campaign should now be empty
    expect(inspirationCount("camp-a")).toBe(0);
    // b's campaign should still have a_ig (not our job to remove)
    expect(inspirationCount("camp-b")).toBe(1);
  });

  it("leaves the creator's manually-added competitors in place", async () => {
    const brand = "brand-M";
    addCampaign(store, { id: "camp-a", userId: "a", brandId: brand });
    addMembership(store, brand, "a");
    const pc = addPublicCreator(store, "INSTAGRAM", "competitor_z");
    addRefreshLink(store, {
      campaignId: "camp-a",
      publicCreatorId: pc.id,
      platform: "INSTAGRAM",
      username: "competitor_z",
      origin: "MANUAL",
    });

    await clearBrandInspirationForCreator(brand, "a");

    expect(linkUsernames(store, "camp-a")).toEqual(["competitor_z"]);
  });
});

describe("reconcileAllBrandInspirations", () => {
  it("adds missing entries and removes orphaned sync-managed ones", async () => {
    const brand = "brand-R";
    addCampaign(store, { id: "camp-a", userId: "a", brandId: brand });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: brand });
    addMembership(store, brand, "a");
    addMembership(store, brand, "b");
    addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: "camp-a" });
    addAccount(store, { userId: "b", platform: "INSTAGRAM", username: "b_ig", campaignId: "camp-b" });

    // Simulate drift: expected links are missing (no sync call), and an old
    // sync-managed row points at an account of a creator who left the brand.
    const ghostPc = addPublicCreator(store, "INSTAGRAM", "ghost_ig", "pc-ghost");
    addRefreshLink(store, {
      campaignId: "camp-a",
      publicCreatorId: ghostPc.id,
      platform: "INSTAGRAM",
      username: "ghost_ig",
      origin: "CAMPAIGN",
    });

    const result = await reconcileAllBrandInspirations();

    expect(result.brandsScanned).toBe(1);
    // 2 expected additions: a_ig in camp-b, b_ig in camp-a
    expect(result.sourcesAdded).toBe(2);
    // The ghost row is sync-managed and no longer qualifies → removed.
    expect(result.sourcesRemoved).toBe(1);
    expect(linkUsernames(store, "camp-a")).toEqual(["b_ig"]);
    expect(linkUsernames(store, "camp-b")).toEqual(["a_ig"]);
  });

  it("is a no-op when no brand campaigns exist", async () => {
    const result = await reconcileAllBrandInspirations();
    expect(result.brandsScanned).toBe(0);
    expect(result.sourcesAdded).toBe(0);
    expect(result.sourcesRemoved).toBe(0);
  });

  it("errors in one brand do not block others", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-1" });
    addMembership(store, "brand-1", "a");
    addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: "camp-a" });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: "brand-2" });
    addCampaign(store, { id: "camp-c", userId: "c", brandId: "brand-2" });
    addMembership(store, "brand-2", "b");
    addMembership(store, "brand-2", "c");
    addAccount(store, { userId: "b", platform: "INSTAGRAM", username: "b_ig", campaignId: "camp-b" });
    addAccount(store, { userId: "c", platform: "TIKTOK", username: "c_tt", campaignId: "camp-c" });

    // Make brand-1's campaign load throw
    store.campaignFindManyThrowsForBrand = "brand-1";

    const result = await reconcileAllBrandInspirations();

    // brand-2 should still be scanned successfully
    expect(result.brandsScanned).toBe(1); // only brand-2 counted (brand-1 threw)
    expect(result.sourcesAdded).toBe(2);
    expect(linkUsernames(store, "camp-b")).toEqual(["c_tt"]);
    expect(linkUsernames(store, "camp-c")).toEqual(["b_ig"]);
  });
});
