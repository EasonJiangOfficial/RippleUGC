/**
 * The nightly group reconciler must include the MASTER in its own group.
 *
 * `reconcileGroupInspiration` used to load `members = campaigns WHERE
 * masterCampaignId = M`. A master's own masterCampaignId is NULL, so the
 * master was excluded from its own group — which made
 * `peerCampaignIdsFor(replica, members)` contain replicas only, and
 * `mergeAdminAssignedIntoExpected`'s `peerIds.has(pc.popularCampaignId)`
 * false for every popular creator an admin assigned TO THE MASTER. With
 * `removeStale: true` the nightly diff then DELETED the replica links that
 * `syncInspirationForAssignedCampaign` had correctly created at assign time.
 *
 * Including the master also makes the master a link RECIPIENT for the first
 * time, so its own genuinely-stale rows are finally removed. That new
 * deletion power is pinned below.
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
  linkUsernames,
} from "./helpers/brand-inspiration-store";
import {
  reconcileAllGroupInspirations,
  reconcileAllBrandInspirations,
  syncInspirationForAssignedCampaign,
} from "@/lib/brand-inspiration";

const store = getStore();

beforeEach(() => resetStore(store));

/** Brandless master + two replicas — the production topology (21 of 23). */
function seedBrandlessGroup() {
  addCampaign(store, { id: "master-M", userId: "owner", isMaster: true });
  addCampaign(store, { id: "rep-a", userId: "a", masterCampaignId: "master-M" });
  addCampaign(store, { id: "rep-b", userId: "b", masterCampaignId: "master-M" });
  addAccount(store, {
    userId: "a",
    platform: "INSTAGRAM",
    username: "a_ig",
    campaignId: "rep-a",
  });
  addAccount(store, {
    userId: "b",
    platform: "TIKTOK",
    username: "b_tt",
    campaignId: "rep-b",
  });
}

describe("nightly group reconciler — master is part of its own group", () => {
  it("keeps the replica links of a creator admin-assigned to the MASTER", async () => {
    seedBrandlessGroup();
    addPublicCreator(store, "INSTAGRAM", "assigned_only", {
      id: "pc-assigned",
      isPopular: true,
      popularCampaignId: "master-M",
    });

    // Assign time creates the replica links correctly today.
    await syncInspirationForAssignedCampaign("master-M");
    expect(linkUsernames(store, "rep-a")).toContain("assigned_only");
    expect(linkUsernames(store, "rep-b")).toContain("assigned_only");

    // The nightly cron must not undo that.
    await reconcileAllGroupInspirations();

    expect(linkUsernames(store, "rep-a")).toContain("assigned_only");
    expect(linkUsernames(store, "rep-b")).toContain("assigned_only");
  });

  it("adds the assign leg from a cold start, without the assign-time entry point", async () => {
    seedBrandlessGroup();
    addPublicCreator(store, "INSTAGRAM", "assigned_only", {
      id: "pc-assigned",
      isPopular: true,
      popularCampaignId: "master-M",
    });

    await reconcileAllGroupInspirations();

    expect(linkUsernames(store, "rep-a")).toContain("assigned_only");
    expect(linkUsernames(store, "rep-b")).toContain("assigned_only");
  });

  it("removes a genuinely stale CAMPAIGN row ON THE MASTER, and only that row", async () => {
    seedBrandlessGroup();
    // Assigned creator — the master legitimately keeps this one.
    addPublicCreator(store, "INSTAGRAM", "assigned_only", {
      id: "pc-assigned",
      isPopular: true,
      popularCampaignId: "master-M",
    });
    // Stale: nobody in the group uses this handle and no admin assigned it.
    const stale = addPublicCreator(store, "TIKTOK", "departed_tt", { id: "pc-stale" });
    addRefreshLink(store, {
      campaignId: "master-M",
      publicCreatorId: stale.id,
      platform: "TIKTOK",
      username: "departed_tt",
      origin: "CAMPAIGN",
    });
    // MANUAL rows are never touched, even now that the master is a recipient.
    const manual = addPublicCreator(store, "INSTAGRAM", "handpicked", { id: "pc-manual" });
    addRefreshLink(store, {
      campaignId: "master-M",
      publicCreatorId: manual.id,
      platform: "INSTAGRAM",
      username: "handpicked",
      origin: "MANUAL",
    });

    await reconcileAllGroupInspirations();

    const onMaster = linkUsernames(store, "master-M").sort();
    // Exactly: the two live replica handles, the assigned creator, the MANUAL
    // row. `departed_tt` is gone — that is the new, bounded deletion power.
    expect(onMaster).toEqual(
      ["a_ig", "assigned_only", "b_tt", "handpicked"].sort(),
    );
    expect(onMaster).not.toContain("departed_tt");
  });

  it("keeps a creator that is BOTH admin-assigned and a live member handle", async () => {
    seedBrandlessGroup();
    // b_tt is a live member handle AND admin-assigned to the master.
    addPublicCreator(store, "TIKTOK", "b_tt", {
      id: "pc-b-tt",
      isPopular: true,
      popularCampaignId: "master-M",
    });

    await reconcileAllGroupInspirations();

    // Peer sees it; its own owner does not (own accounts aren't inspiration).
    expect(linkUsernames(store, "rep-a")).toContain("b_tt");
    expect(linkUsernames(store, "rep-b")).not.toContain("b_tt");
  });

  it("still removes the links when the admin assignment is cleared", async () => {
    seedBrandlessGroup();
    const pc = addPublicCreator(store, "INSTAGRAM", "assigned_only", {
      id: "pc-assigned",
      isPopular: true,
      popularCampaignId: "master-M",
    });
    await reconcileAllGroupInspirations();
    expect(linkUsernames(store, "rep-a")).toContain("assigned_only");

    // Admin un-assigns.
    pc.popularCampaignId = null;
    pc.isPopular = false;

    await reconcileAllGroupInspirations();

    expect(linkUsernames(store, "rep-a")).not.toContain("assigned_only");
    expect(linkUsernames(store, "rep-b")).not.toContain("assigned_only");
    expect(linkUsernames(store, "master-M")).not.toContain("assigned_only");
  });

  it("a branded replica of a brandless master: the two reconcilers do not undo each other", async () => {
    // The production shape: master + one sibling are brandless, one replica
    // carries a brandId. reconcileOneBrand's campaign set is `brandId = B`,
    // so without the group expansion the branded replica has NO peers there
    // and its links are deleted — then the group pass re-adds them, forever.
    addCampaign(store, { id: "master-M", userId: "owner", isMaster: true });
    addCampaign(store, { id: "rep-a", userId: "a", masterCampaignId: "master-M" });
    addCampaign(store, {
      id: "rep-branded",
      userId: "b",
      brandId: "brand-B",
      masterCampaignId: "master-M",
    });
    addMembership(store, "brand-B", "b");
    addAccount(store, {
      userId: "a",
      platform: "INSTAGRAM",
      username: "a_ig",
      campaignId: "rep-a",
    });
    addAccount(store, {
      userId: "b",
      platform: "TIKTOK",
      username: "b_tt",
      campaignId: "rep-branded",
    });

    const settle = async () => {
      await reconcileAllBrandInspirations();
      await reconcileAllGroupInspirations();
    };

    await settle();
    const afterFirst = {
      master: linkUsernames(store, "master-M").sort(),
      repA: linkUsernames(store, "rep-a").sort(),
      branded: linkUsernames(store, "rep-branded").sort(),
    };
    // The branded replica must actually see its brandless peer.
    expect(afterFirst.branded).toContain("a_ig");

    // Second pass must be a no-op — no oscillation.
    await settle();
    expect(linkUsernames(store, "master-M").sort()).toEqual(afterFirst.master);
    expect(linkUsernames(store, "rep-a").sort()).toEqual(afterFirst.repA);
    expect(linkUsernames(store, "rep-branded").sort()).toEqual(afterFirst.branded);

    // And the brand pass alone must not strip the group links.
    await reconcileAllBrandInspirations();
    expect(linkUsernames(store, "rep-branded").sort()).toEqual(afterFirst.branded);
  });
});
