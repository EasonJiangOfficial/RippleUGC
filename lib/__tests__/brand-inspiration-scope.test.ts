/**
 * Campaign-scoping tests for the "Same-Campaign Creators" sync
 * (lib/brand-inspiration.ts) — regression suite for the over-sync bug where
 * EVERY ConnectedAccount owned by every brand member was linked into every
 * sibling campaign (fitness/trading/personal accounts polluting an unrelated
 * brand campaign, plus spc_… placeholder rows).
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
  addPostTarget,
  addPublicCreator,
  addRefreshLink,
  failPublicCreatorUpsert,
  linkPublicCreatorId,
  linksForCampaign,
  linkUsernames,
} from "./helpers/brand-inspiration-store";
import {
  syncBrandInspirationForCreator,
  syncGroupInspirationForCreator,
  reconcileAllBrandInspirations,
  reconcileBrandInspiration,
  reconcileGroupInspiration,
  removeCreatorFromBrandInspiration,
} from "@/lib/brand-inspiration";

const store = getStore();

/** Brand-P fixture: two creators, each with a campaign-attached account. */
function seedBrandP() {
  addCampaign(store, { id: "camp-b", userId: "beschy", brandId: "brand-P" });
  addCampaign(store, { id: "camp-j", userId: "jordan", brandId: "brand-P" });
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
}

beforeEach(() => resetStore(store));

describe("scope (i): accounts used on OTHER brands / no campaign are NOT synced", () => {
  it("excludes a member's account that is attached to another brand's campaign", async () => {
    seedBrandP();
    // Beschy's fitness account is attached to a DIFFERENT brand's campaign.
    addCampaign(store, { id: "camp-fit", userId: "beschy", brandId: "brand-F" });
    addMembership(store, "brand-F", "beschy");
    addAccount(store, {
      userId: "beschy",
      platform: "INSTAGRAM",
      username: "beschydoesfitness",
      campaignId: "camp-fit",
    });

    await syncBrandInspirationForCreator("brand-P", "beschy");

    // Jordan's Phrasly campaign sees ONLY the account beschy uses for Phrasly.
    expect(linkUsernames(store, "camp-j")).toEqual(["beschy_phrasly"]);
    // And the other brand's campaign was not touched by brand-P's sync.
    expect(linkUsernames(store, "camp-fit")).toEqual([]);
  });

  it("excludes a member's personal account with no campaign attachment", async () => {
    seedBrandP();
    addAccount(store, {
      userId: "beschy",
      platform: "TIKTOK",
      username: "beschy_personal",
      campaignId: null,
    });

    await syncBrandInspirationForCreator("brand-P", "beschy");

    expect(linkUsernames(store, "camp-j")).toEqual(["beschy_phrasly"]);
  });

  it("does not leak accounts across master groups of the SAME brand", async () => {
    // Brand-B runs two separate campaign groups (two masters).
    addCampaign(store, { id: "m1", userId: "brand-B", brandId: "brand-B", isMaster: true });
    addCampaign(store, { id: "m2", userId: "brand-B", brandId: "brand-B", isMaster: true });
    addCampaign(store, { id: "r1a", userId: "alice", brandId: "brand-B", masterCampaignId: "m1" });
    addCampaign(store, { id: "r1b", userId: "bob", brandId: "brand-B", masterCampaignId: "m1" });
    addCampaign(store, { id: "r2c", userId: "carol", brandId: "brand-B", masterCampaignId: "m2" });
    addMembership(store, "brand-B", "alice");
    addMembership(store, "brand-B", "bob");
    addMembership(store, "brand-B", "carol");
    addAccount(store, { userId: "alice", platform: "INSTAGRAM", username: "alice_ig", campaignId: "r1a" });
    addAccount(store, { userId: "bob", platform: "TIKTOK", username: "bob_tt", campaignId: "r1b" });
    addAccount(store, { userId: "carol", platform: "INSTAGRAM", username: "carol_ig", campaignId: "r2c" });

    await syncBrandInspirationForCreator("brand-B", "alice");

    // Group 1 members see each other…
    expect(linkUsernames(store, "r1a")).toEqual(["bob_tt"]);
    expect(linkUsernames(store, "r1b")).toEqual(["alice_ig"]);
    // …but carol's group-2 campaign never sees group-1 accounts.
    expect(linkUsernames(store, "r2c")).toEqual([]);
  });
});

describe("scope (ii): accounts actually posting for the campaign ARE synced", () => {
  /**
   * Jordan has an attached account (jordan_ig, from seedBrandP) AND posts to
   * the SAME campaign from a second, never-attached account (jordan_tt) —
   * both are real candidates for camp-b (beschy's peer campaign). Since the
   * most-viral-account-per-creator selection (owner ruling 2026-07-23) keeps
   * only ONE account per real creator, these two sub-tests prove the posting
   * leg's account (a) IS collected as a genuine candidate — not silently
   * dropped — and (b) is the one actually chosen once it's the more viral
   * signal, exactly like the attached leg would be.
   */
  function seedJordanTwoAccountsOnCampJ() {
    seedBrandP();
    // Jordan posts to camp-j from a second account that was never attached.
    const posting = addAccount(store, {
      userId: "jordan",
      platform: "TIKTOK",
      username: "jordan_tt",
      campaignId: null,
    });
    addPostTarget(store, posting.id, "camp-j");
    // …and posts to a DIFFERENT brand's campaign from a third account.
    addCampaign(store, { id: "camp-x", userId: "jordan", brandId: "brand-X" });
    const offBrand = addAccount(store, {
      userId: "jordan",
      platform: "TIKTOK",
      username: "jordan_offbrand",
      campaignId: null,
    });
    addPostTarget(store, offBrand.id, "camp-x");
  }

  it("collects the posting-only account as a real candidate, but keeps only the attached one on a tie (no scrape data for either)", async () => {
    seedJordanTwoAccountsOnCampJ();

    await syncBrandInspirationForCreator("brand-P", "jordan");

    // Neither account has ever been scraped — the stable first-encountered
    // tie-break keeps the ATTACHED account (jordan_ig), not the posting-only
    // one. The off-brand account never appears anywhere.
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
    const allLinked = [...store.refreshLinks.values()].map((r) => r.username);
    expect(allLinked).not.toContain("jordan_offbrand");
  });

  it("the posting-only account wins when IT has the real view signal (attached ≠ automatically preferred)", async () => {
    seedJordanTwoAccountsOnCampJ();
    // jordan_tt (posting-only) is the one with real scraped videos; the
    // merely-attached jordan_ig has never been scraped.
    addPublicCreator(store, "TIKTOK", "jordan_tt", { videoCount: 3, maxVideoViews: 40_000 });

    await syncBrandInspirationForCreator("brand-P", "jordan");

    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_tt"]);
  });
});

describe("scope (iii): reconcile removes over-synced rows, preserves manual rows", () => {
  it("cleans up sync-managed junk but never touches MANUAL rows", async () => {
    seedBrandP();
    // Pre-fix pollution in jordan's campaign: beschy's fitness account and a
    // provider-placeholder handle, both linked by the old over-broad sync.
    const fitnessPc = addPublicCreator(store, "INSTAGRAM", "beschydoesfitness");
    addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: fitnessPc.id,
      platform: "INSTAGRAM",
      username: "beschydoesfitness",
      origin: "CAMPAIGN",
    });
    const junkPc = addPublicCreator(store, "TIKTOK", "spc_zN5luhJMvD6U");
    addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: junkPc.id,
      platform: "TIKTOK",
      username: "spc_zN5luhJMvD6U",
      origin: "CAMPAIGN",
    });
    // The brand also manually tracks a competitor — must survive untouched.
    const manualPc = addPublicCreator(store, "INSTAGRAM", "competitor_x");
    addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: manualPc.id,
      platform: "INSTAGRAM",
      username: "competitor_x",
      origin: "MANUAL",
    });

    const result = await reconcileAllBrandInspirations();

    expect(result.brandsScanned).toBe(1);
    // Removed exactly the two polluted sync-managed rows.
    expect(result.sourcesRemoved).toBe(2);
    // Added the two legitimate campaign-scoped accounts.
    expect(result.sourcesAdded).toBe(2);
    expect(linkUsernames(store, "camp-j")).toEqual(["beschy_phrasly", "competitor_x"]);
    const manualRow = linksForCampaign(store, "camp-j").find(
      (r) => r.username === "competitor_x",
    );
    expect(manualRow?.origin).toBe("MANUAL");
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
  });

  it("does not flip an existing MANUAL row to CAMPAIGN when the account qualifies", async () => {
    seedBrandP();
    // Brand already manually tracks jordan's campaign account in camp-b.
    const pc = addPublicCreator(store, "INSTAGRAM", "jordan_ig");
    addRefreshLink(store, {
      campaignId: "camp-b",
      publicCreatorId: pc.id,
      platform: "INSTAGRAM",
      username: "jordan_ig",
      origin: "MANUAL",
    });

    const result = await reconcileAllBrandInspirations();

    const rows = linksForCampaign(store, "camp-b");
    expect(rows).toHaveLength(1);
    expect(rows[0].origin).toBe("MANUAL");
    expect(result.sourcesRemoved).toBe(0);
  });

  it("group reconcile also removes stale rows and adds scoped ones", async () => {
    // Standalone master group (no brand).
    addCampaign(store, { id: "master-1", userId: "admin-1", isMaster: true });
    addCampaign(store, { id: "g1", userId: "uma", masterCampaignId: "master-1" });
    addCampaign(store, { id: "g2", userId: "vic", masterCampaignId: "master-1" });
    addAccount(store, { userId: "uma", platform: "INSTAGRAM", username: "uma_ig", campaignId: "g1" });
    // Vic's unrelated personal account was over-synced into g1 by the old code.
    addAccount(store, { userId: "vic", platform: "TIKTOK", username: "vic_personal", campaignId: null });
    const stalePc = addPublicCreator(store, "TIKTOK", "vic_personal");
    addRefreshLink(store, {
      campaignId: "g1",
      publicCreatorId: stalePc.id,
      platform: "TIKTOK",
      username: "vic_personal",
      origin: "CAMPAIGN",
    });

    const result = await reconcileGroupInspiration("master-1");

    // The master is part of its own group now, so admin-1 is a third member
    // creator and master-1 is a link RECIPIENT: it gets uma_ig too.
    expect(result.syncsRun).toBe(3);
    expect(result.sourcesRemoved).toBe(1);
    expect(result.sourcesAdded).toBe(2); // uma_ig → g2 and → master-1
    expect(linkUsernames(store, "g1")).toEqual([]);
    expect(linkUsernames(store, "g2")).toEqual(["uma_ig"]);
    expect(linkUsernames(store, "master-1")).toEqual(["uma_ig"]);
  });
});

describe("scope (iv): placeholder, disconnected, and junk accounts are excluded", () => {
  it("never syncs placeholder usernames, disconnected accounts, display-name junk, or unscrapeable platforms", async () => {
    seedBrandP();
    // Post-for-Me placeholder handle attached to the campaign.
    addAccount(store, {
      userId: "jordan",
      platform: "TIKTOK",
      username: "spc_zN5luhJMvD6U",
      campaignId: "camp-j",
    });
    addAccount(store, {
      userId: "jordan",
      platform: "TIKTOK",
      username: "sa_1AbCdEfGh",
      campaignId: "camp-j",
    });
    // Disconnected account still attached to the campaign row.
    addAccount(store, {
      userId: "jordan",
      platform: "INSTAGRAM",
      username: "jordan_old",
      campaignId: "camp-j",
      disconnectedAt: new Date(),
    });
    // PFM sometimes stores a TikTok display name instead of the handle.
    addAccount(store, {
      userId: "jordan",
      platform: "TIKTOK",
      username: "Maria Baio",
      campaignId: "camp-j",
    });
    // The scraper can't fetch YouTube accounts — don't create dead rows.
    addAccount(store, {
      userId: "jordan",
      platform: "YOUTUBE",
      username: "jordanchannel",
      campaignId: "camp-j",
    });

    await syncBrandInspirationForCreator("brand-P", "jordan");

    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
  });

  it("normalizes mixed-case usernames to lowercase so @Maria and @maria can't fork", async () => {
    seedBrandP();
    // A THIRD member (kim), not jordan — jordan already has jordan_ig
    // (seedBrandP), and giving her a second qualifying account here would
    // trigger the most-viral-account-per-creator selection (a DIFFERENT
    // concern, covered in "scope (ii)"), muddying what this test checks:
    // mixed-case username normalization on its own.
    addCampaign(store, { id: "camp-k", userId: "kim", brandId: "brand-P" });
    addMembership(store, "brand-P", "kim");
    addAccount(store, {
      userId: "kim",
      platform: "TIKTOK",
      username: "BeschyLifts",
      campaignId: "camp-k",
    });

    await syncBrandInspirationForCreator("brand-P", "jordan");

    expect(linkUsernames(store, "camp-b")).toEqual(["beschylifts", "jordan_ig"]);
  });
});

describe("scope (xi): most-viral-account-per-creator selection (owner ruling 2026-07-23)", () => {
  it("prefers the viral IG over a private/empty TikTok for the SAME creator (the owner's reported case)", async () => {
    seedBrandP();
    // Jordan connects BOTH an Instagram (117 scraped videos, real views) and
    // a TikTok (private — the scraper returned zero videos) to camp-j.
    addAccount(store, {
      userId: "jordan",
      platform: "TIKTOK",
      username: "jordan_tt_private",
      campaignId: "camp-j",
    });
    addPublicCreator(store, "TIKTOK", "jordan_tt_private", {
      videoCount: 0,
      maxVideoViews: 0,
      scrapeError: "Account is private",
    });
    addPublicCreator(store, "INSTAGRAM", "jordan_ig", {
      videoCount: 117,
      maxVideoViews: 842_000,
    });

    await syncBrandInspirationForCreator("brand-P", "jordan");

    // Beschy's campaign (camp-b) sees only jordan's viral, healthy account —
    // never the dead TikTok sibling.
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
    const allLinked = [...store.refreshLinks.values()].map((r) => r.username);
    expect(allLinked).not.toContain("jordan_tt_private");
  });

  it("falls back to the errored/empty account when it's the creator's ONLY qualifying account", async () => {
    seedBrandP();
    // beschy_phrasly (seeded by seedBrandP) has never been scraped and has
    // no sibling account — "nothing better exists", so it still surfaces.
    await syncBrandInspirationForCreator("brand-P", "beschy");

    expect(linkUsernames(store, "camp-j")).toEqual(["beschy_phrasly"]);
  });

  it("a later reconcile drops the loser account's stale link once it stops being selected", async () => {
    seedBrandP();
    addAccount(store, {
      userId: "jordan",
      platform: "TIKTOK",
      username: "jordan_tt_dead",
      campaignId: "camp-j",
    });
    // Pre-existing sync-managed link for the SOON-TO-LOSE account, as if an
    // earlier (pre-selection) sync had linked it before this feature shipped.
    const deadPc = addPublicCreator(store, "TIKTOK", "jordan_tt_dead", {
      videoCount: 0,
      maxVideoViews: 0,
    });
    addRefreshLink(store, {
      campaignId: "camp-b",
      publicCreatorId: deadPc.id,
      platform: "TIKTOK",
      username: "jordan_tt_dead",
      origin: "CAMPAIGN",
    });
    addPublicCreator(store, "INSTAGRAM", "jordan_ig", {
      videoCount: 40,
      maxVideoViews: 500_000,
    });

    const result = await reconcileAllBrandInspirations();

    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
    expect(result.sourcesRemoved).toBeGreaterThanOrEqual(1);
  });
});

describe("scope (v): idempotency", () => {
  it("repeated syncs create no duplicates", async () => {
    seedBrandP();

    await syncBrandInspirationForCreator("brand-P", "beschy");
    const after1 = store.refreshLinks.size;
    expect(after1).toBe(2); // beschy_phrasly→camp-j, jordan_ig→camp-b

    await syncBrandInspirationForCreator("brand-P", "beschy");
    await syncBrandInspirationForCreator("brand-P", "jordan");
    expect(store.refreshLinks.size).toBe(after1);
  });

  it("a second reconcile run is a no-op", async () => {
    seedBrandP();
    const junkPc = addPublicCreator(store, "INSTAGRAM", "over_synced");
    addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: junkPc.id,
      platform: "INSTAGRAM",
      username: "over_synced",
      origin: "CAMPAIGN",
    });

    const first = await reconcileAllBrandInspirations();
    expect(first.sourcesAdded).toBe(2);
    expect(first.sourcesRemoved).toBe(1);

    const second = await reconcileAllBrandInspirations();
    expect(second.sourcesAdded).toBe(0);
    expect(second.sourcesRemoved).toBe(0);
    expect(linkUsernames(store, "camp-j")).toEqual(["beschy_phrasly"]);
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
  });
});

describe("group sync scoping", () => {
  it("only syncs accounts used for member campaigns of the group", async () => {
    addCampaign(store, { id: "master-2", userId: "admin-2", isMaster: true });
    addCampaign(store, { id: "h1", userId: "uma", masterCampaignId: "master-2" });
    addCampaign(store, { id: "h2", userId: "vic", masterCampaignId: "master-2" });
    addAccount(store, { userId: "uma", platform: "INSTAGRAM", username: "uma_ig", campaignId: "h1" });
    addAccount(store, { userId: "uma", platform: "TIKTOK", username: "uma_other", campaignId: null });
    addAccount(store, { userId: "vic", platform: "TIKTOK", username: "vic_tt", campaignId: "h2" });

    await syncGroupInspirationForCreator("master-2", "uma");

    expect(linkUsernames(store, "h1")).toEqual(["vic_tt"]);
    expect(linkUsernames(store, "h2")).toEqual(["uma_ig"]);
  });
});

describe("removeCreatorFromBrandInspiration (disconnect flow)", () => {
  it("removes legacy mixed-case sync rows case-insensitively but leaves MANUAL rows", async () => {
    seedBrandP();
    // A third brand member whose campaign manually tracks the same handle.
    // (One campaign can only hold ONE link per handle — the lowercased
    // RefreshTarget dedupKey — so the MANUAL row lives on another campaign.)
    addCampaign(store, { id: "camp-k", userId: "kim", brandId: "brand-P" });
    addMembership(store, "brand-P", "kim");
    // Legacy sync row created by the old code with the raw-cased username.
    const legacyPc = addPublicCreator(store, "TIKTOK", "BeschyLifts");
    addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: legacyPc.id,
      platform: "TIKTOK",
      username: "BeschyLifts",
      origin: "CAMPAIGN",
    });
    // Kim manually tracks the same handle (lowercase row) — must survive.
    addRefreshLink(store, {
      campaignId: "camp-k",
      publicCreatorId: addPublicCreator(store, "TIKTOK", "beschylifts").id,
      platform: "TIKTOK",
      username: "beschylifts",
      origin: "MANUAL",
    });

    await removeCreatorFromBrandInspiration("brand-P", "beschy", {
      platform: "TIKTOK",
      username: "BeschyLifts",
    });

    // The sync-managed row is gone from camp-j…
    expect(linksForCampaign(store, "camp-j")).toHaveLength(0);
    // …but the MANUAL row for the same handle is untouched.
    const remaining = linksForCampaign(store, "camp-k");
    expect(remaining).toHaveLength(1);
    expect(remaining[0].origin).toBe("MANUAL");
  });
});

describe("scope (vi): stale / cross-brand PostTarget accounts are excluded", () => {
  it("never syncs an account whose owner is not a campaign-set owner (stale/foreign PostTarget)", async () => {
    seedBrandP();
    // A stale (or corrupt) PostTarget on jordan's brand-P campaign points at an
    // account owned by an OUTSIDER who owns no campaign in this brand set —
    // e.g. they left the brand, or the row references another brand's account.
    // It must never sync a foreign account into a brand-P campaign.
    const foreign = addAccount(store, {
      userId: "stranger",
      platform: "TIKTOK",
      username: "stranger_tt",
      campaignId: null,
    });
    addPostTarget(store, foreign.id, "camp-j");

    await syncBrandInspirationForCreator("brand-P", "jordan");

    // camp-b sees only jordan's real campaign account — the foreign stranger_tt
    // (reachable only via the stale PostTarget) is filtered by the owner guard.
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
    // Legitimate peer sync still works (camp-j picks up beschy's real account).
    expect(linkUsernames(store, "camp-j")).toEqual(["beschy_phrasly"]);
    // The foreign account never appears anywhere in this brand set.
    const allLinked = [...store.refreshLinks.values()].map((r) => r.username);
    expect(allLinked).not.toContain("stranger_tt");
  });
});

describe("scope (vii): brand-owned campaigns are not sync recipients", () => {
  it("neither adds links to nor removes links from a campaign owned by the brand org", async () => {
    seedBrandP();
    // The brand org's own campaign sits in the same brand set. Pre-scoping
    // behavior: the brand owner was dropped from the sync entirely, so this
    // campaign never gained or lost rows — that must be preserved.
    addCampaign(store, { id: "camp-own", userId: "brand-P", brandId: "brand-P" });
    // A pre-existing CAMPAIGN row on the brand campaign (e.g. admin-seeded)
    // must survive the reconcile untouched.
    const seededPc = addPublicCreator(store, "INSTAGRAM", "admin_seeded");
    addRefreshLink(store, {
      campaignId: "camp-own",
      publicCreatorId: seededPc.id,
      platform: "INSTAGRAM",
      username: "admin_seeded",
      origin: "CAMPAIGN",
    });

    const result = await reconcileAllBrandInspirations();

    // Creators still sync to each other…
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
    expect(linkUsernames(store, "camp-j")).toEqual(["beschy_phrasly"]);
    // …but the brand-owned campaign is untouched in BOTH directions: no
    // creator accounts were added, and its existing row was not reconciled away.
    expect(linkUsernames(store, "camp-own")).toEqual(["admin_seeded"]);
    expect(result.sourcesRemoved).toBe(0);
  });
});

describe("scope (viii): legacy mixed-case PublicCreator rows survive reconcile", () => {
  it("keeps a live CAMPAIGN link whose PublicCreator row is mixed-case — no delete, no duplicate", async () => {
    seedBrandP();
    // Legacy identity row stored with raw casing (PublicCreator's unique key
    // is exact-case) + a still-valid Same-Campaign link on camp-j for
    // beschy's campaign-attached account. The sync resolves the handle
    // lowercase-normalized — that must NOT orphan this row or its link.
    const legacyPc = addPublicCreator(store, "INSTAGRAM", "Beschy_Phrasly");
    const seeded = addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: legacyPc.id,
      platform: "INSTAGRAM",
      username: "Beschy_Phrasly",
      origin: "CAMPAIGN",
    });

    const result = await reconcileAllBrandInspirations();

    // The link is kept — not deleted for pointing at the mixed-case row —
    // and not duplicated (one link per campaign + lowercased dedupKey).
    expect(result.sourcesRemoved).toBe(0);
    const links = linksForCampaign(store, "camp-j");
    expect(links).toHaveLength(1);
    expect(links[0].id).toBe(seeded.id);
    expect(links[0].origin).toBe("CAMPAIGN");
    // The legacy row keeps serving the identity (still renders through the
    // shared target) — no parallel lowercase row was forked next to it.
    expect(linkPublicCreatorId(store, links[0])).toBe(legacyPc.id);
    expect(store.publicCreators.get("INSTAGRAM:beschy_phrasly")).toBeUndefined();
    expect(linkUsernames(store, "camp-j")).toEqual(["Beschy_Phrasly"]);
    // The other direction still syncs normally.
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
  });
});

describe("scope (ix): adding a missing link never repoints a shared mixed-case target", () => {
  it("campaign B gains the link while campaign A's MANUAL link keeps its mixed-case row", async () => {
    seedBrandP();
    addCampaign(store, { id: "camp-k", userId: "kim", brandId: "brand-P" });
    addMembership(store, "brand-P", "kim");
    // Both casings of beschy's handle coexist as PublicCreator rows
    // (exact-case unique key). Jordan MANUALLY tracks the handle — his link's
    // shared target points at the MIXED-case row (with its scrape history).
    const mixedPc = addPublicCreator(store, "INSTAGRAM", "Beschy_Phrasly");
    addPublicCreator(store, "INSTAGRAM", "beschy_phrasly");
    const manualLink = addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: mixedPc.id,
      platform: "INSTAGRAM",
      username: "Beschy_Phrasly",
      origin: "MANUAL",
    });

    // camp-k is missing the link — the reconcile adds it.
    const result = await reconcileAllBrandInspirations();

    // camp-k gained links for its peers' accounts (beschy's handle + jordan's
    // own account), ADOPTING the target's current (mixed-case) row for the
    // shared handle rather than the lowercase one…
    expect(linkUsernames(store, "camp-k")).toEqual(["Beschy_Phrasly", "jordan_ig"]);
    const kBeschyLink = linksForCampaign(store, "camp-k").find(
      (l) => linkPublicCreatorId(store, l) === mixedPc.id,
    );
    expect(kBeschyLink).toBeDefined();
    // …and camp-j's MANUAL link still renders the mixed-case row: the shared
    // dedupKey target was NOT repointed onto the lowercase row by the add.
    const jLinks = linksForCampaign(store, "camp-j");
    expect(jLinks).toHaveLength(1);
    expect(jLinks[0].id).toBe(manualLink.id);
    expect(jLinks[0].origin).toBe("MANUAL");
    expect(linkPublicCreatorId(store, jLinks[0])).toBe(mixedPc.id);
    expect(linkUsernames(store, "camp-j")).toEqual(["Beschy_Phrasly"]);
    expect(result.sourcesRemoved).toBe(0);
  });
});

describe("scope (x): a TARGET-LESS mixed-case row is ADOPTED on link, never forked", () => {
  it("adopts the existing mixed-case PublicCreator instead of creating a lowercase parallel", async () => {
    seedBrandP();
    // A PublicCreator row for beschy's handle already exists with raw casing
    // (e.g. seeded by an earlier popular-creator sync) but has NO
    // RefreshTarget / inspiration link yet — the exact gap where the old
    // fallback (upsert by exact-lowercase platform_username) would MISS this
    // row and fork a parallel lowercase "beschy_phrasly" row, rendering the
    // empty forked row while orphaning this one.
    const mixedPc = addPublicCreator(store, "INSTAGRAM", "Beschy_Phrasly");

    const result = await reconcileAllBrandInspirations();

    // camp-j gains beschy's handle — ADOPTING the pre-existing mixed-case row.
    const jLinks = linksForCampaign(store, "camp-j");
    expect(jLinks).toHaveLength(1);
    expect(linkPublicCreatorId(store, jLinks[0])).toBe(mixedPc.id);
    expect(linkUsernames(store, "camp-j")).toEqual(["Beschy_Phrasly"]);

    // No parallel lowercase row was forked next to the adopted mixed-case one.
    expect(store.publicCreators.get("INSTAGRAM:beschy_phrasly")).toBeUndefined();

    // The other direction still syncs normally (jordan_ig into camp-b) and both
    // adds are counted.
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
    expect(result.sourcesAdded).toBe(2);
    expect(result.sourcesRemoved).toBe(0);
  });

  it("still creates the exact-lowercase row when NO row exists for the handle", async () => {
    // Control: with no pre-existing PublicCreator for beschy's handle, the
    // fallback must still mint the lowercase row (no adopt candidate).
    seedBrandP();

    await reconcileAllBrandInspirations();

    const forked = store.publicCreators.get("INSTAGRAM:beschy_phrasly");
    expect(forked).toBeDefined();
    const jLinks = linksForCampaign(store, "camp-j");
    expect(jLinks).toHaveLength(1);
    expect(linkPublicCreatorId(store, jLinks[0])).toBe(forked!.id);
    expect(linkUsernames(store, "camp-j")).toEqual(["beschy_phrasly"]);
  });
});

describe("reconcile-vs-move race: stale snapshot never re-adds a moved account", () => {
  it("skips adding a link whose account moved away between snapshot and add", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-1" });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: "brand-1" });
    addMembership(store, "brand-1", "a");
    addMembership(store, "brand-1", "b");
    const acct = addAccount(store, {
      userId: "a",
      platform: "INSTAGRAM",
      username: "a_ig",
      campaignId: "camp-a",
    });

    // The account is moved off camp-a AFTER the reconcile's initial snapshot
    // read (call 1) but BEFORE its fresh re-verify read (call 2) — exactly
    // the window where the move route's own reconcile already cleaned peers.
    store.onConnectedAccountFindMany = (call) => {
      if (call === 2) acct.campaignId = null;
    };

    const result = await reconcileAllBrandInspirations();

    // The stale snapshot must NOT re-add a_ig into camp-b.
    expect(result.sourcesAdded).toBe(0);
    expect(linkUsernames(store, "camp-b")).toEqual([]);
  });

  it("adds normally when the account did not move (fresh read confirms)", async () => {
    addCampaign(store, { id: "camp-a", userId: "a", brandId: "brand-1" });
    addCampaign(store, { id: "camp-b", userId: "b", brandId: "brand-1" });
    addMembership(store, "brand-1", "a");
    addMembership(store, "brand-1", "b");
    addAccount(store, {
      userId: "a",
      platform: "INSTAGRAM",
      username: "a_ig",
      campaignId: "camp-a",
    });

    const result = await reconcileAllBrandInspirations();

    expect(result.sourcesAdded).toBe(1);
    expect(linkUsernames(store, "camp-b")).toEqual(["a_ig"]);
  });
});

describe("reconcileBrandInspiration surfaces failures via ok", () => {
  it("reports ok:false (zero counts) when the underlying reconcile throws", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      store.campaignFindManyThrowsForBrand = "brand-broken";

      const result = await reconcileBrandInspiration("brand-broken");

      expect(result).toEqual({ added: 0, removed: 0, ok: false });
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("reports ok:true on a healthy reconcile", async () => {
    seedBrandP();

    const result = await reconcileBrandInspiration("brand-P");

    expect(result.ok).toBe(true);
    expect(result.added).toBe(2); // beschy_phrasly→camp-j, jordan_ig→camp-b
  });
});

describe("delete-blocking guard: resolution failures never mass-delete CAMPAIGN rows", () => {
  /** Seed a stale CAMPAIGN row on camp-j that a HEALTHY reconcile would delete. */
  function seedStaleRow(): void {
    const stalePc = addPublicCreator(store, "INSTAGRAM", "old_stale");
    addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: stalePc.id,
      platform: "INSTAGRAM",
      username: "old_stale",
      origin: "CAMPAIGN",
    });
  }

  it("(a) one resolution failure among many → NO deletes, resolved upserts still land", async () => {
    seedBrandP();
    seedStaleRow();
    // beschy_phrasly (expected on camp-j) fails to resolve → keep-set incomplete.
    failPublicCreatorUpsert(store, "INSTAGRAM", "beschy_phrasly");

    const result = await reconcileAllBrandInspirations();

    // Delete step is blocked — the stale row survives this run.
    expect(result.sourcesRemoved).toBe(0);
    // The account that DID resolve is still linked (jordan_ig → camp-b).
    expect(result.sourcesAdded).toBe(1);
    expect(linkUsernames(store, "camp-b")).toEqual(["jordan_ig"]);
    // beschy_phrasly could not resolve, so camp-j keeps only its stale row.
    expect(linkUsernames(store, "camp-j")).toEqual(["old_stale"]);
  });

  it("(b) all resolutions fail → no deletes, failure surfaced/logged", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      seedBrandP();
      seedStaleRow();
      // Every expected account fails to resolve (provider/DB outage).
      failPublicCreatorUpsert(store, "INSTAGRAM", "beschy_phrasly");
      failPublicCreatorUpsert(store, "INSTAGRAM", "jordan_ig");

      const result = await reconcileAllBrandInspirations();

      expect(result.sourcesAdded).toBe(0);
      expect(result.sourcesRemoved).toBe(0);
      // Stale row untouched — nothing deleted despite it no longer qualifying.
      expect(linkUsernames(store, "camp-j")).toEqual(["old_stale"]);
      // Failure is surfaced: per-account error + the removal-skipped warning.
      expect(errorSpy).toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("skipping stale-link removal"),
      );
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("(c) genuinely zero candidates + zero failures → stale rows ARE removed", async () => {
    // Two brand-Z members, neither with any campaign-attached / posting account
    // → the candidate set is genuinely empty, with NO resolution failures.
    addCampaign(store, { id: "camp-b", userId: "beschy", brandId: "brand-Z" });
    addCampaign(store, { id: "camp-j", userId: "jordan", brandId: "brand-Z" });
    addMembership(store, "brand-Z", "beschy");
    addMembership(store, "brand-Z", "jordan");
    const ghostPc = addPublicCreator(store, "INSTAGRAM", "ghost_acct");
    addRefreshLink(store, {
      campaignId: "camp-j",
      publicCreatorId: ghostPc.id,
      platform: "INSTAGRAM",
      username: "ghost_acct",
      origin: "CAMPAIGN",
    });

    const result = await reconcileAllBrandInspirations();

    // Empty-because-genuinely-empty is safe to clean — unlike empty-because-failed.
    expect(result.sourcesRemoved).toBe(1);
    expect(linkUsernames(store, "camp-j")).toEqual([]);
  });
});
