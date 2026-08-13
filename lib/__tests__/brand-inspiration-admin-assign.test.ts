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
  addRefreshLink,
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

/**
 * REGRESSION (data loss): every admin-assigned creator on a campaign must
 * survive the most-viral-account-per-creator narrowing.
 *
 * The shipped tests above only ever used ONE admin-assigned creator, which hid
 * the bug: all admin assignments were stamped with the SAME synthetic owner id,
 * and pickMostViralAccountPerCreator groups by userId and keeps exactly one
 * account per group — so a campaign's entire assigned set collapsed to a single
 * survivor. Because the keep-set (expectedPcIds) is built from the POST-
 * narrowing map and syncInspirationForAssignedCampaign always passes
 * removeStale, the collapsed-away creators were both never added AND deleted if
 * previously linked. Measured in production: 16 of 23 campaigns with an admin
 * assignment had more than one assigned creator (Phrasly 15, Liftoff 12, …).
 */
describe("Same-Campaign Creators — MULTIPLE admin assignments on one campaign", () => {
  // Deliberately spread across the whole view-signal ranking so a
  // collapse-to-one-survivor keeps `matthew.study` (most videos + most views)
  // and drops the rest — the exact production shape that was reproduced.
  const ADMIN_ASSIGNED = [
    { username: "matthew.study", maxVideoViews: 1_200_000, videoCount: 8 },
    { username: "wendy.studying", maxVideoViews: 640_000, videoCount: 5 },
    { username: "alfonsostudy", maxVideoViews: 90_000, videoCount: 3 },
    { username: "duststudies", maxVideoViews: 0, videoCount: 0 },
  ] as const;

  const pcIdFor = (username: string) => `pc-${username}`;

  function seedGroupWithFourAssignments(): void {
    addCampaign(store, {
      id: "master-x",
      userId: "brand-X",
      brandId: "brand-X",
      isMaster: true,
    });
    addCampaign(store, {
      id: "camp-1",
      userId: "member-one",
      brandId: "brand-X",
      masterCampaignId: "master-x",
    });
    addCampaign(store, {
      id: "camp-2",
      userId: "member-two",
      brandId: "brand-X",
      masterCampaignId: "master-x",
    });
    addMembership(store, "brand-X", "member-one");
    addMembership(store, "brand-X", "member-two");
    // Live membership leg: one real member account, so the assigned set is
    // narrowed alongside a genuine owner-grouped row.
    addAccount(store, {
      userId: "member-one",
      platform: "INSTAGRAM",
      username: "member_one_ig",
      campaignId: "camp-1",
    });
    for (const row of ADMIN_ASSIGNED) {
      addPublicCreator(store, "TIKTOK", row.username, {
        id: pcIdFor(row.username),
        isPopular: true,
        popularCampaignId: "master-x",
        maxVideoViews: row.maxVideoViews,
        videoCount: row.videoCount,
      });
    }
  }

  const assignedUsernames = ADMIN_ASSIGNED.map((r) => r.username);

  it("links EVERY admin-assigned creator, not just the most viral one", async () => {
    seedGroupWithFourAssignments();

    await syncInspirationForAssignedCampaign("master-x");

    // member-one's own campaign: all four assignments, none of its own account.
    expect(linkUsernames(store, "camp-1").sort()).toEqual(
      [...assignedUsernames].sort(),
    );
    // member-two's campaign: all four assignments PLUS the live peer account.
    expect(linkUsernames(store, "camp-2").sort()).toEqual(
      [...assignedUsernames, "member_one_ig"].sort(),
    );
  });

  it("keeps all of them across a second removeStale sync (none land in toRemove)", async () => {
    seedGroupWithFourAssignments();

    await syncInspirationForAssignedCampaign("master-x");
    // A second pass re-derives the keep-set and deletes anything missing from
    // it — the collapse showed up here as silent deletion, not just a no-add.
    await syncInspirationForAssignedCampaign("master-x");

    expect(linkUsernames(store, "camp-1").sort()).toEqual(
      [...assignedUsernames].sort(),
    );
    expect(linkUsernames(store, "camp-2").sort()).toEqual(
      [...assignedUsernames, "member_one_ig"].sort(),
    );
  });

  it("never deletes an already-linked admin-assigned creator", async () => {
    seedGroupWithFourAssignments();
    // Pre-existing sync-managed links for every assignment (the state of a
    // campaign that was reconciled before the collapse was introduced).
    for (const camp of ["camp-1", "camp-2"]) {
      for (const row of ADMIN_ASSIGNED) {
        addRefreshLink(store, {
          campaignId: camp,
          publicCreatorId: pcIdFor(row.username),
          platform: "TIKTOK",
          username: row.username,
          origin: "CAMPAIGN",
        });
      }
    }

    await syncInspirationForAssignedCampaign("master-x");

    expect(linkUsernames(store, "camp-1").sort()).toEqual(
      [...assignedUsernames].sort(),
    );
    expect(linkUsernames(store, "camp-2").sort()).toEqual(
      [...assignedUsernames, "member_one_ig"].sort(),
    );
  });
});

/**
 * A creator must never be shown their OWN account as inspiration.
 *
 * collectExpectedAccounts enforces that (`acc.userId === campaign.userId`), but
 * the admin-assign leg stamps a SYNTHETIC owner id that can never equal a real
 * campaign.userId — so a member's own handle re-entered their own campaign's
 * expected set through an admin assignment. That is not hypothetical:
 * persistDerivedBrandCampaignAssignments auto-assigns a creator's own
 * PLATFORM-sourced handle to the master their ConnectedAccount joined
 * (7 such origin=CAMPAIGN links measured in production).
 */
describe("Same-Campaign Creators — admin assignments respect own-account exclusion", () => {
  function seedGroup(): void {
    addCampaign(store, {
      id: "master-y",
      userId: "brand-Y",
      brandId: "brand-Y",
      isMaster: true,
    });
    addCampaign(store, {
      id: "camp-alexis",
      userId: "alexis",
      brandId: "brand-Y",
      masterCampaignId: "master-y",
    });
    addCampaign(store, {
      id: "camp-angelo",
      userId: "angelo",
      brandId: "brand-Y",
      masterCampaignId: "master-y",
    });
    addMembership(store, "brand-Y", "alexis");
    addMembership(store, "brand-Y", "angelo");
  }

  it("does not sync a member's own ATTACHED handle into their own campaign", async () => {
    seedGroup();
    addAccount(store, {
      userId: "alexis",
      platform: "INSTAGRAM",
      username: "alexishustlin",
      campaignId: "camp-alexis",
    });
    // The creator's own handle, auto-assigned to the master as a popular creator.
    addPublicCreator(store, "INSTAGRAM", "alexishustlin", {
      id: "pc-alexis-own",
      isPopular: true,
      popularCampaignId: "master-y",
    });

    await syncInspirationForAssignedCampaign("master-y");

    expect(linkUsernames(store, "camp-alexis")).not.toContain("alexishustlin");
    // Peers still see it — the exclusion is per-owner, not a global drop.
    expect(linkUsernames(store, "camp-angelo")).toContain("alexishustlin");
  });

  it("does not sync a member's own UNATTACHED handle into their own campaign", async () => {
    seedGroup();
    // A personal account the member owns but never attached to any campaign in
    // the set — still theirs, so still not inspiration for them.
    addAccount(store, {
      userId: "angelo",
      platform: "TIKTOK",
      username: "buildwithgelo",
      campaignId: null,
    });
    addPublicCreator(store, "TIKTOK", "buildwithgelo", {
      id: "pc-angelo-own",
      isPopular: true,
      popularCampaignId: "master-y",
    });

    await syncInspirationForAssignedCampaign("master-y");

    expect(linkUsernames(store, "camp-angelo")).not.toContain("buildwithgelo");
    expect(linkUsernames(store, "camp-alexis")).toContain("buildwithgelo");
  });

  it("still syncs an admin assignment nobody in the group owns", async () => {
    seedGroup();
    addAccount(store, {
      userId: "alexis",
      platform: "INSTAGRAM",
      username: "alexishustlin",
      campaignId: "camp-alexis",
    });
    addPublicCreator(store, "TIKTOK", "external_competitor", {
      id: "pc-external",
      isPopular: true,
      popularCampaignId: "master-y",
    });

    await syncInspirationForAssignedCampaign("master-y");

    expect(linkUsernames(store, "camp-alexis")).toContain("external_competitor");
    expect(linkUsernames(store, "camp-angelo")).toContain("external_competitor");
  });
});
