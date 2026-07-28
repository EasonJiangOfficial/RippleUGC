/**
 * Same-Campaign Creators must include admin Popular Creators assignments
 * (popularCampaignId) in addition to live campaign membership.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { vi } from "vitest";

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
  linkUsernames,
} from "./helpers/brand-inspiration-store";
import {
  syncBrandInspirationForCreator,
  syncInspirationForAssignedCampaign,
} from "@/lib/brand-inspiration";

const store = getStore();

beforeEach(() => resetStore(store));

describe("Same-Campaign Creators — admin popularCampaignId union", () => {
  it("syncs an admin-assigned popular creator into peer campaigns even with no live attachment", async () => {
    addCampaign(store, {
      id: "master-phrasly",
      userId: "brand-P",
      brandId: "brand-P",
      isMaster: true,
    });
    addCampaign(store, {
      id: "camp-b",
      userId: "beschy",
      brandId: "brand-P",
      masterCampaignId: "master-phrasly",
    });
    addCampaign(store, {
      id: "camp-j",
      userId: "jordan",
      brandId: "brand-P",
      masterCampaignId: "master-phrasly",
    });
    addMembership(store, "brand-P", "beschy");
    addMembership(store, "brand-P", "jordan");
    // Live membership: only beschy has an attached account.
    addAccount(store, {
      userId: "beschy",
      platform: "INSTAGRAM",
      username: "beschy_phrasly",
      campaignId: "camp-b",
    });
    // Admin assigned an external popular creator to the Phrasly master —
    // never attached to either replica.
    addPublicCreator(store, "INSTAGRAM", "competitor_ig", {
      id: "pc-competitor",
      isPopular: true,
      popularCampaignId: "master-phrasly",
    });

    await syncBrandInspirationForCreator("brand-P", "beschy");

    // Jordan (peer) should see both the live peer account AND the admin assign.
    expect(linkUsernames(store, "camp-j").sort()).toEqual(
      ["beschy_phrasly", "competitor_ig"].sort(),
    );
    // Beschy should see the admin assign (not their own account).
    expect(linkUsernames(store, "camp-b")).toContain("competitor_ig");
    expect(linkUsernames(store, "camp-b")).not.toContain("beschy_phrasly");
  });

  it("drops an admin-assigned creator from the group when popularCampaignId is cleared (removeStale)", async () => {
    addCampaign(store, {
      id: "master-phrasly",
      userId: "brand-P",
      brandId: "brand-P",
      isMaster: true,
    });
    addCampaign(store, {
      id: "camp-b",
      userId: "beschy",
      brandId: "brand-P",
      masterCampaignId: "master-phrasly",
    });
    addCampaign(store, {
      id: "camp-j",
      userId: "jordan",
      brandId: "brand-P",
      masterCampaignId: "master-phrasly",
    });
    addMembership(store, "brand-P", "beschy");
    addMembership(store, "brand-P", "jordan");
    addAccount(store, {
      userId: "beschy",
      platform: "INSTAGRAM",
      username: "beschy_phrasly",
      campaignId: "camp-b",
    });
    addAccount(store, {
      userId: "jordan",
      platform: "INSTAGRAM",
      username: "jordan_ig",
      campaignId: "camp-j",
    });
    const pc = addPublicCreator(store, "TIKTOK", "admin_pick", {
      id: "pc-admin",
      isPopular: true,
      popularCampaignId: "master-phrasly",
    });

    await syncInspirationForAssignedCampaign("master-phrasly");
    expect(linkUsernames(store, "camp-b")).toContain("admin_pick");
    expect(linkUsernames(store, "camp-j")).toContain("admin_pick");

    // Clear the admin assignment — next stale-removing sync should drop it,
    // while live membership links remain.
    pc.popularCampaignId = null;
    pc.isPopular = true;
    await syncInspirationForAssignedCampaign("master-phrasly");

    expect(linkUsernames(store, "camp-b")).not.toContain("admin_pick");
    expect(linkUsernames(store, "camp-j")).not.toContain("admin_pick");
    expect(linkUsernames(store, "camp-b")).toContain("jordan_ig");
    expect(linkUsernames(store, "camp-j")).toContain("beschy_phrasly");
  });
});
