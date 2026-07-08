/**
 * Tests for reconcileAllBrandInspirations — the daily drift-repair cron.
 *
 * Runs on the shared in-memory store (helpers/brand-inspiration-store) under
 * the campaign-scoped rules: only accounts attached to / posting for a
 * campaign in the group are expected; stale sync-managed rows are removed.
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
  addPostTarget,
  addPublicCreator,
  addRefreshLink,
  linkUsernames,
} from "./helpers/brand-inspiration-store";
import { reconcileAllBrandInspirations } from "@/lib/brand-inspiration";

const store = getStore();

beforeEach(() => resetStore(store));

describe("reconcileAllBrandInspirations", () => {
  it("returns zero counts when no brand campaigns exist", async () => {
    const result = await reconcileAllBrandInspirations();
    expect(result).toEqual({ brandsScanned: 0, sourcesAdded: 0, sourcesRemoved: 0 });
  });

  it("adds missing inspiration entries for drifted brands", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-1" });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: "brand-1" });
    addMembership(store, "brand-1", "a");
    addMembership(store, "brand-1", "b");
    addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: "camp-a" });
    addAccount(store, { userId: "b", platform: "TIKTOK", username: "b_tt", campaignId: "camp-b" });

    const result = await reconcileAllBrandInspirations();

    expect(result.brandsScanned).toBe(1);
    // Expected: a_ig in camp-b, b_tt in camp-a → 2 additions
    expect(result.sourcesAdded).toBe(2);
    expect(result.sourcesRemoved).toBe(0);
  });

  it("counts an account as campaign-scoped when it posted for the campaign", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-1" });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: "brand-1" });
    addMembership(store, "brand-1", "a");
    addMembership(store, "brand-1", "b");
    // a's account is not attached but has posted for camp-a.
    const acct = addAccount(store, { userId: "a", platform: "INSTAGRAM", username: "a_ig", campaignId: null });
    addPostTarget(store, acct.id, "camp-a");

    const result = await reconcileAllBrandInspirations();

    expect(result.sourcesAdded).toBe(1);
    expect(linkUsernames(store, "camp-b")).toEqual(["a_ig"]);
  });

  it("removes stale sync-managed rows but preserves MANUAL rows", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-1" });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: "brand-1" });
    addMembership(store, "brand-1", "a");
    addMembership(store, "brand-1", "b");
    // b's only account is NOT used for any brand-1 campaign.
    addAccount(store, { userId: "b", platform: "TIKTOK", username: "b_offtopic", campaignId: null });
    const stalePc = addPublicCreator(store, "TIKTOK", "b_offtopic");
    addRefreshLink(store, {
      campaignId: "camp-a",
      publicCreatorId: stalePc.id,
      platform: "TIKTOK",
      username: "b_offtopic",
      origin: "CAMPAIGN",
    });
    const manualPc = addPublicCreator(store, "INSTAGRAM", "handpicked");
    addRefreshLink(store, {
      campaignId: "camp-a",
      publicCreatorId: manualPc.id,
      platform: "INSTAGRAM",
      username: "handpicked",
      origin: "MANUAL",
    });

    const result = await reconcileAllBrandInspirations();

    expect(result.sourcesRemoved).toBe(1);
    expect(linkUsernames(store, "camp-a")).toEqual(["handpicked"]);
  });

  it("errors in one brand do not block others", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-1" });
    addCampaign(store, { id: "camp-c", userId: "c", brandId: "brand-2" });
    addCampaign(store, { id: "camp-d", userId: "d", brandId: "brand-2" });
    addMembership(store, "brand-1", "a");
    addMembership(store, "brand-2", "c");
    addMembership(store, "brand-2", "d");
    addAccount(store, { userId: "c", platform: "INSTAGRAM", username: "c_ig", campaignId: "camp-c" });
    addAccount(store, { userId: "d", platform: "TIKTOK", username: "d_tt", campaignId: "camp-d" });

    // Make brand-1's campaign load throw
    store.campaignFindManyThrowsForBrand = "brand-1";

    const result = await reconcileAllBrandInspirations();

    // brand-2 should still be scanned successfully
    expect(result.brandsScanned).toBe(1); // only brand-2 counted (brand-1 threw)
    expect(result.sourcesAdded).toBe(2);
  });
});
