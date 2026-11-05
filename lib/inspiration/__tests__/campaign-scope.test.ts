/**
 * Unit tests for the pure campaign-scoping helpers used by the
 * "Same-Campaign Creators" sync (lib/inspiration/campaign-scope.ts).
 */
import { describe, it, expect } from "vitest";
import {
  isSyncableInspirationUsername,
  normalizeInspirationUsername,
  peerCampaignIdsFor,
  pickMostViralAccountPerCreator,
  NO_ACCOUNT_VIEW_SIGNAL,
  SYNCABLE_INSPIRATION_PLATFORMS,
  type AccountViewSignal,
  type CampaignGroupInfo,
} from "@/lib/inspiration/campaign-scope";

describe("isSyncableInspirationUsername", () => {
  it("accepts real IG/TikTok handles", () => {
    expect(isSyncableInspirationUsername("beschy_phrasly")).toBe(true);
    expect(isSyncableInspirationUsername("maria.baio")).toBe(true);
    expect(isSyncableInspirationUsername("alexi.trades")).toBe(true);
    expect(isSyncableInspirationUsername("jordanlifts0")).toBe(true);
    expect(isSyncableInspirationUsername("@handle")).toBe(true); // leading @ stripped
    expect(isSyncableInspirationUsername("  padded  ")).toBe(true);
  });

  it("rejects Post-for-Me placeholder ids", () => {
    expect(isSyncableInspirationUsername("spc_zN5luhJMvD6U")).toBe(false);
    expect(isSyncableInspirationUsername("spc_3J834qPHqtxa")).toBe(false);
    expect(isSyncableInspirationUsername("sa_1AbCdEfGh")).toBe(false);
    expect(isSyncableInspirationUsername("SPC_UPPER")).toBe(false);
  });

  it("rejects empty and display-name-ish strings", () => {
    expect(isSyncableInspirationUsername("")).toBe(false);
    expect(isSyncableInspirationUsername("   ")).toBe(false);
    expect(isSyncableInspirationUsername("Maria Baio")).toBe(false); // space
    expect(isSyncableInspirationUsername("maria🌸")).toBe(false); // emoji
    expect(isSyncableInspirationUsername("@")).toBe(false);
  });

  it("does not reject handles merely CONTAINING spc/sa", () => {
    expect(isSyncableInspirationUsername("spacer_fit")).toBe(true);
    expect(isSyncableInspirationUsername("salsa_dancer")).toBe(true);
    expect(isSyncableInspirationUsername("my_spc_handle")).toBe(true);
  });

  // 2026-11-04: the shared predicate (lib/platform-display.ts) matches the
  // stored PFM id's SHAPE, so a real handle that merely starts with spc_ / sa_
  // syncs; the ids above still never do.
  it("syncs a real handle that STARTS with spc_ or sa_", () => {
    expect(isSyncableInspirationUsername("spc_studio")).toBe(true);
    expect(isSyncableInspirationUsername("spc_designs")).toBe(true);
    expect(isSyncableInspirationUsername("sa_maria.lifts")).toBe(true);
  });
});

describe("normalizeInspirationUsername", () => {
  it("lowercases, trims, and strips a leading @", () => {
    expect(normalizeInspirationUsername("@Maria")).toBe("maria");
    expect(normalizeInspirationUsername("BeschyLifts")).toBe("beschylifts");
    expect(normalizeInspirationUsername("  handle ")).toBe("handle");
  });
});

describe("SYNCABLE_INSPIRATION_PLATFORMS", () => {
  it("only contains platforms the scraper supports (matches the manual-add form)", () => {
    expect(SYNCABLE_INSPIRATION_PLATFORMS).toEqual(["INSTAGRAM", "TIKTOK"]);
  });
});

describe("peerCampaignIdsFor", () => {
  const c = (
    id: string,
    userId: string,
    masterCampaignId: string | null = null,
    isMaster = false,
  ): CampaignGroupInfo => ({ id, userId, masterCampaignId, isMaster });

  it("groups replicas with their master and siblings only", () => {
    const all = [
      c("m1", "brand", null, true),
      c("r1a", "alice", "m1"),
      c("r1b", "bob", "m1"),
      c("m2", "brand", null, true),
      c("r2c", "carol", "m2"),
    ];
    expect(peerCampaignIdsFor(all[1], all).sort()).toEqual(["m1", "r1a", "r1b"]);
    expect(peerCampaignIdsFor(all[4], all).sort()).toEqual(["m2", "r2c"]);
  });

  it("groups a master with its replicas", () => {
    const all = [c("m1", "brand", null, true), c("r1a", "alice", "m1"), c("x", "dan")];
    expect(peerCampaignIdsFor(all[0], all).sort()).toEqual(["m1", "r1a"]);
  });

  it("falls back to the whole candidate set for legacy ungrouped campaigns", () => {
    const all = [c("legacy-1", "a"), c("legacy-2", "b"), c("m1", "brand", null, true)];
    expect(peerCampaignIdsFor(all[0], all).sort()).toEqual(["legacy-1", "legacy-2", "m1"]);
  });

  it("works when the master is missing from the candidate set (group-only view)", () => {
    const members = [c("r1a", "alice", "m1"), c("r1b", "bob", "m1")];
    expect(peerCampaignIdsFor(members[0], members).sort()).toEqual(["r1a", "r1b"]);
  });
});

describe("pickMostViralAccountPerCreator", () => {
  interface Acc {
    userId: string;
    platform: "INSTAGRAM" | "TIKTOK";
    username: string;
  }
  const acc = (userId: string, platform: Acc["platform"], username: string): Acc => ({
    userId,
    platform,
    username,
  });
  const signal = (
    overrides: Partial<AccountViewSignal> = {},
  ): AccountViewSignal => ({ ...NO_ACCOUNT_VIEW_SIGNAL, ...overrides });

  it("passes through creators who contribute only one account, unchanged and in order", () => {
    const accounts = [
      acc("jordan", "INSTAGRAM", "jordan_ig"),
      acc("beschy", "TIKTOK", "beschy_tt"),
    ];
    const result = pickMostViralAccountPerCreator(accounts, () => NO_ACCOUNT_VIEW_SIGNAL);
    expect(result).toEqual(accounts);
  });

  it("prefers the account with scraped videos over one with none (the owner's IG-vs-dead-TikTok case)", () => {
    const ig = acc("jordan", "INSTAGRAM", "jordanlifts0");
    const tt = acc("jordan", "TIKTOK", "jordanlifts0_tt");
    const signals = new Map([
      [ig, signal({ hasVideos: true, viewSignal: 50_000 })],
      [tt, signal({ hasVideos: false })], // private/empty
    ]);
    const result = pickMostViralAccountPerCreator([tt, ig], (a) => signals.get(a)!);
    expect(result).toEqual([ig]);
  });

  it("among accounts that both have videos, prefers the higher view signal", () => {
    const small = acc("jordan", "TIKTOK", "jordan_small");
    const big = acc("jordan", "INSTAGRAM", "jordan_big");
    const signals = new Map([
      [small, signal({ hasVideos: true, viewSignal: 1_200 })],
      [big, signal({ hasVideos: true, viewSignal: 980_000 })],
    ]);
    const result = pickMostViralAccountPerCreator([small, big], (a) => signals.get(a)!);
    expect(result).toEqual([big]);
  });

  it("prefers a healthy account with videos over one with videos AND a scrapeError", () => {
    const errored = acc("jordan", "INSTAGRAM", "jordan_errored");
    const healthy = acc("jordan", "TIKTOK", "jordan_healthy");
    const signals = new Map([
      [errored, signal({ hasVideos: true, hasError: true, viewSignal: 999_999 })],
      [healthy, signal({ hasVideos: true, hasError: false, viewSignal: 10 })],
    ]);
    const result = pickMostViralAccountPerCreator([errored, healthy], (a) => signals.get(a)!);
    expect(result).toEqual([healthy]);
  });

  it("keeps the FIRST account when every candidate has no signal at all (stable tie-break)", () => {
    const first = acc("jordan", "INSTAGRAM", "jordan_ig");
    const second = acc("jordan", "TIKTOK", "jordan_tt");
    const result = pickMostViralAccountPerCreator(
      [first, second],
      () => NO_ACCOUNT_VIEW_SIGNAL,
    );
    expect(result).toEqual([first]);
  });

  it("keeps each creator's own winner independently, preserving original relative order of survivors", () => {
    const jordanIg = acc("jordan", "INSTAGRAM", "jordan_ig");
    const jordanTt = acc("jordan", "TIKTOK", "jordan_tt");
    const beschy = acc("beschy", "INSTAGRAM", "beschy_ig");
    const carolBig = acc("carol", "INSTAGRAM", "carol_big");
    const carolSmall = acc("carol", "TIKTOK", "carol_small");
    const signals = new Map([
      [jordanIg, signal({ hasVideos: true, viewSignal: 5 })],
      [jordanTt, signal()], // loses to jordanIg
      [beschy, signal({ hasVideos: true, viewSignal: 1 })],
      [carolBig, signal({ hasVideos: true, viewSignal: 100 })],
      [carolSmall, signal({ hasVideos: true, viewSignal: 1 })], // loses to carolBig
    ]);
    const result = pickMostViralAccountPerCreator(
      [jordanIg, jordanTt, beschy, carolBig, carolSmall],
      (a) => signals.get(a)!,
    );
    // Original relative order preserved: jordanIg (idx 0) < beschy (idx 2) < carolBig (idx 3).
    expect(result).toEqual([jordanIg, beschy, carolBig]);
  });
});
