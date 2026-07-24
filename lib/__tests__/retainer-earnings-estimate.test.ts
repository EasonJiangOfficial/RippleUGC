/**
 * Retainer in the creator-facing earnings ESTIMATES (pay-structure
 * unification, stack 2).
 *
 * SCOPE — read this before extending: these two functions are ESTIMATE paths
 * (the campaign page's headline total and the creator dashboard total). The
 * REAL ledger is the pay-cycle engine (lib/pay-cycle-service.ts, pinned by
 * lib/__tests__/pay-cycle-stack2-retainer.test.ts). Nothing here moves money.
 *
 * The two money semantics pinned here:
 *
 *   1. The retainer is ADDITIVE — never a participant in the REPLACE max().
 *      A REPLACE campaign pays max(baseBonus, cpm) for the videos and the
 *      retainer ON TOP. Folding it into the max would silently swallow it
 *      whenever video pay exceeded it.
 *   2. It is counted ONCE PER CAMPAIGN — not per connected account and not
 *      per video — and it is owed even to a creator who has not posted yet
 *      (the engine pays every active roster member, zero-post included).
 *
 * Plus the regression floor both share: an absent / disabled / non-positive
 * retainer must leave the pre-retainer total byte-identical, so the existing
 * callers (budget-cap spend.ts) are untouched.
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { composeCampaignTotal } from "@/lib/campaign-earnings";
import {
  calcSnapshotDashboardEarnings,
  type CampaignRateScope,
  type SnapshotPostRow,
} from "@/lib/dashboard-earnings";

// ── composeCampaignTotal (campaign page headline total) ────────────────────

const rows = (...pairs: [number, number][]) =>
  pairs.map(([baseBonus, cpm]) => ({ lanes: { baseBonus, cpm } }));

describe("composeCampaignTotal — retainer argument", () => {
  it("defaults to 0, so every existing caller is byte-identical", () => {
    // budget-cap spend.ts calls the 2-arg form; this pins that contract.
    expect(composeCampaignTotal(rows([75, 25]), null)).toBe(100);
    expect(composeCampaignTotal(rows([75, 25]), "ADD")).toBe(100);
    expect(composeCampaignTotal(rows([100, 40]), "REPLACE")).toBe(100);
  });

  it("ADD mode: the retainer is added on top of the summed lanes", () => {
    expect(composeCampaignTotal(rows([75, 25], [10, 5]), "ADD", 250)).toBe(365);
  });

  it("REPLACE mode: the retainer is ADDITIVE, not part of the max()", () => {
    // max(baseBonus 100, cpm 40) = 100, then + 250. A retainer folded into
    // the max would have been swallowed entirely here.
    expect(composeCampaignTotal(rows([100, 40]), "REPLACE", 250)).toBe(350);
  });

  it("REPLACE mode: still additive when the retainer DWARFS the video pay", () => {
    // The mirror case — max(10, 4) = 10, + 5000. If the retainer competed in
    // the max the creator would lose the $10 of video pay.
    expect(composeCampaignTotal(rows([10, 4]), "REPLACE", 5000)).toBe(5010);
  });

  it("pays the retainer on a campaign with NO videos yet", () => {
    expect(composeCampaignTotal([], "ADD", 250)).toBe(250);
    expect(composeCampaignTotal([], "REPLACE", 250)).toBe(250);
  });

  it.each([
    [0, "zero"],
    [-50, "negative"],
    [Number.NaN, "NaN"],
    [Number.POSITIVE_INFINITY, "Infinity"],
  ])("floors a %s retainer to 0 (%s) rather than corrupting the total", (retainer) => {
    expect(composeCampaignTotal(rows([75, 25]), "ADD", retainer as number)).toBe(100);
  });
});

// ── calcSnapshotDashboardEarnings (creator dashboard total) ────────────────

function makeScope(
  campaignId: string,
  over: Partial<CampaignRateScope> = {},
): CampaignRateScope {
  return {
    campaignId,
    fallback: {
      paymentPerVideo: 0,
      basePayMinViews: 0,
      viewBonuses: [],
      viewBonusMode: "REPLACE",
      cpmRatePerUnit: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: [],
      cpmMode: "ADD",
      cpmMinViews: null,
      tierEvaluationMode: "PER_VIDEO",
    },
    ...over,
  };
}

function makeSnapshotPost(over: Partial<SnapshotPostRow> = {}): SnapshotPostRow {
  return {
    id: "p0",
    viewCount: 0,
    connectedAccountId: "acct1",
    postedAt: new Date("2026-05-01T00:00:00Z"),
    excludeFromEarnings: false,
    manualEarningsOverride: null,
    unifiedVideoLink: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    ...over,
  };
}

/** One $30-per-video post on `acct`, so the video pay is a known constant. */
const paidPost = (acct: string, id: string) =>
  makeSnapshotPost({
    id,
    connectedAccountId: acct,
    viewCount: 10_000,
    paymentPerVideoSnapshot: new Prisma.Decimal(30),
  });

describe("calcSnapshotDashboardEarnings — retainer folding", () => {
  it("leaves the total untouched when no scope enables a retainer", () => {
    const scopes = new Map([["acct1", makeScope("camp1")]]);
    expect(calcSnapshotDashboardEarnings([paidPost("acct1", "p1")], scopes)).toBe(30);
  });

  it("adds an enabled retainer on top of the video pay", () => {
    const scopes = new Map([
      ["acct1", makeScope("camp1", { retainerEnabled: true, retainerAmount: 250 })],
    ]);
    expect(calcSnapshotDashboardEarnings([paidPost("acct1", "p1")], scopes)).toBe(280);
  });

  it("counts ONE retainer per campaign, not one per connected account", () => {
    // Two accounts on the SAME campaign: the creator is owed a single
    // retainer. Keying by accountId instead of campaignId would double it.
    const scope = { retainerEnabled: true, retainerAmount: 250 };
    const scopes = new Map([
      ["acct1", makeScope("camp1", scope)],
      ["acct2", makeScope("camp1", scope)],
    ]);
    const posts = [paidPost("acct1", "p1"), paidPost("acct2", "p2")];
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(60 + 250);
  });

  it("counts each retainer campaign separately", () => {
    const scopes = new Map([
      ["acct1", makeScope("camp1", { retainerEnabled: true, retainerAmount: 250 })],
      ["acct2", makeScope("camp2", { retainerEnabled: true, retainerAmount: 100 })],
    ]);
    const posts = [paidPost("acct1", "p1"), paidPost("acct2", "p2")];
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(60 + 350);
  });

  it("owes the retainer to a creator who has NOT posted yet (zero-post member)", () => {
    // The engine pays every active roster member, zero-post creators included,
    // so the estimate must not require a post to surface it.
    const scopes = new Map([
      ["acct1", makeScope("camp1", { retainerEnabled: true, retainerAmount: 250 })],
    ]);
    expect(calcSnapshotDashboardEarnings([], scopes)).toBe(250);
  });

  it("ignores a retainer that is enabled but has no usable amount", () => {
    for (const retainerAmount of [null, 0, -50]) {
      const scopes = new Map([
        ["acct1", makeScope("camp1", { retainerEnabled: true, retainerAmount })],
      ]);
      expect(calcSnapshotDashboardEarnings([paidPost("acct1", "p1")], scopes)).toBe(30);
    }
  });

  it("ignores a positive amount while the lane is DISABLED", () => {
    // A campaign that turned its retainer off must stop showing it, even
    // though the amount column still holds the old value.
    const scopes = new Map([
      ["acct1", makeScope("camp1", { retainerEnabled: false, retainerAmount: 250 })],
    ]);
    expect(calcSnapshotDashboardEarnings([paidPost("acct1", "p1")], scopes)).toBe(30);
  });

  it("mixes retainer and non-retainer campaigns correctly", () => {
    const scopes = new Map([
      ["acct1", makeScope("camp1", { retainerEnabled: true, retainerAmount: 250 })],
      ["acct2", makeScope("camp2")],
    ]);
    const posts = [paidPost("acct1", "p1"), paidPost("acct2", "p2")];
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(60 + 250);
  });
});
