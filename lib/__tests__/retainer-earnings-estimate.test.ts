/**
 * Retainer in the creator-facing earnings ESTIMATES (pay-structure
 * unification, stack 2).
 *
 * SCOPE — read this before extending: these are ESTIMATE paths (the campaign
 * page's headline total and the creator dashboard total). The REAL ledger is
 * the pay-cycle engine (lib/pay-cycle-service.ts, pinned by
 * lib/__tests__/pay-cycle-stack2-retainer.test.ts). Nothing here moves money.
 *
 * THE RULING these tests pin (M4): a retainer accrues PER PAY CYCLE, and none
 * of the estimate surfaces know how many cycles have elapsed —
 * calcSnapshotDashboardEarnings is pure over posts + rate scopes, neither of
 * its callers queries PayCycle, retainerAmount is mutable so multiplying
 * today's amount by a historical count misstates history, and the day/month
 * scopes filter by postedAt (a retainer has no post date). Adding exactly ONE
 * cycle's retainer to a LIFETIME total therefore produces a headline that is
 * systematically N× low while looking authoritative — worse than the previous
 * $0, which at least did not claim to be the answer.
 *
 * So:
 *   1. Neither estimate total contains the retainer. Both are VIDEO PAY ONLY,
 *      which also makes the campaign page's day/month/lifetime scopes mutually
 *      consistent (the fold used to appear in lifetime and vanish elsewhere)
 *      and makes the campaign page / /api/dashboard / community aggregate
 *      agree by construction.
 *   2. The retainer is reported as its own clearly-labelled PER-CYCLE figure
 *      via sumRetainerPerCycle, derived from CAMPAIGNS — not from the
 *      per-connected-account rate scopes, which drop a retainer campaign that
 *      has no connected account even though the engine still owes it.
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { composeCampaignTotal } from "@/lib/campaign-earnings";
import {
  calcSnapshotDashboardEarnings,
  sumRetainerPerCycle,
  type CampaignRateScope,
  type SnapshotPostRow,
} from "@/lib/dashboard-earnings";

// ── composeCampaignTotal (campaign page headline total) ────────────────────

const rows = (...pairs: [number, number][]) =>
  pairs.map(([baseBonus, cpm]) => ({ lanes: { baseBonus, cpm } }));

describe("composeCampaignTotal — video pay only", () => {
  it("composes the lanes and stops there", () => {
    expect(composeCampaignTotal(rows([75, 25]), null)).toBe(100);
    expect(composeCampaignTotal(rows([75, 25]), "ADD")).toBe(100);
    expect(composeCampaignTotal(rows([100, 40]), "REPLACE")).toBe(100);
  });

  it("takes NO retainer argument — a stray third arg cannot inflate the total", () => {
    // Guards the M4 ruling at the type AND runtime level: the retainer knob is
    // gone, so a caller that still passes one (or a JS caller that always
    // could) gets the video-pay total, never video pay + one cycle.
    const withStrayArg = composeCampaignTotal as unknown as (
      r: ReturnType<typeof rows>,
      m: string | null,
      x: number,
    ) => number;
    expect(withStrayArg(rows([75, 25], [10, 5]), "ADD", 250)).toBe(115);
    expect(withStrayArg(rows([100, 40]), "REPLACE", 250)).toBe(100);
    expect(withStrayArg([], "ADD", 250)).toBe(0);
    expect(composeCampaignTotal.length).toBe(2);
  });

  it("a campaign with no videos estimates $0, not one cycle's retainer", () => {
    expect(composeCampaignTotal([], "ADD")).toBe(0);
    expect(composeCampaignTotal([], "REPLACE")).toBe(0);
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
    markedIrrelevantAt: null,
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

describe("calcSnapshotDashboardEarnings — video pay only", () => {
  it("returns the video pay when no retainer is anywhere in play", () => {
    const scopes = new Map([["acct1", makeScope("camp1")]]);
    expect(calcSnapshotDashboardEarnings([paidPost("acct1", "p1")], scopes)).toBe(30);
  });

  it("does NOT add a retainer even when the scope carries one", () => {
    // The scope type no longer declares retainer fields, but the route builds
    // these objects from Prisma rows — pin that stray properties can't leak
    // back into the total if a future edit re-adds them upstream.
    const scopes = new Map([
      [
        "acct1",
        {
          ...makeScope("camp1"),
          retainerEnabled: true,
          retainerAmount: 250,
        } as CampaignRateScope,
      ],
    ]);
    expect(calcSnapshotDashboardEarnings([paidPost("acct1", "p1")], scopes)).toBe(30);
  });

  it("a creator with no posts on a retainer campaign estimates $0 video pay", () => {
    // Not a regression: the retainer they ARE owed is reported by
    // sumRetainerPerCycle as a per-cycle figure, not smuggled into a lifetime
    // total that would then be N× low.
    const scopes = new Map([
      [
        "acct1",
        { ...makeScope("camp1"), retainerEnabled: true, retainerAmount: 250 } as CampaignRateScope,
      ],
    ]);
    expect(calcSnapshotDashboardEarnings([], scopes)).toBe(0);
  });
});

// ── sumRetainerPerCycle (the separate, honest figure) ──────────────────────

describe("sumRetainerPerCycle", () => {
  it("sums the enabled retainers across campaigns", () => {
    expect(
      sumRetainerPerCycle([
        { id: "camp1", retainerEnabled: true, retainerAmount: 250 },
        { id: "camp2", retainerEnabled: true, retainerAmount: 100 },
      ]),
    ).toBe(350);
  });

  it("counts a retainer campaign with NO connected accounts", () => {
    // THE accountScopes DROP this replaces: the old derivation only ran inside
    // `for (const acc of campaign.connectedAccounts)`, so a roster member who
    // had not connected an account saw $0 even though the pay-cycle engine
    // (activeRetainerAmount) pays them. Campaign-keyed input has no such hole.
    expect(
      sumRetainerPerCycle([{ id: "camp-no-accounts", retainerEnabled: true, retainerAmount: 250 }]),
    ).toBe(250);
  });

  it("counts each campaign ONCE even if it appears twice", () => {
    expect(
      sumRetainerPerCycle([
        { id: "camp1", retainerEnabled: true, retainerAmount: 250 },
        { id: "camp1", retainerEnabled: true, retainerAmount: 250 },
      ]),
    ).toBe(250);
  });

  it("ignores a positive amount while the lane is DISABLED", () => {
    expect(
      sumRetainerPerCycle([{ id: "camp1", retainerEnabled: false, retainerAmount: 250 }]),
    ).toBe(0);
  });

  it.each<[number | null, string]>([
    [null, "null"],
    [0, "zero"],
    [-50, "negative"],
    [Number.NaN, "NaN"],
    [Number.POSITIVE_INFINITY, "Infinity"],
  ])(
    "treats an enabled lane with a %s amount as OFF (%s) — matching activeRetainerAmount",
    (retainerAmount) => {
      expect(
        sumRetainerPerCycle([
          { id: "camp1", retainerEnabled: true, retainerAmount },
        ]),
      ).toBe(0);
    },
  );

  it("is 0 for a creator on no retainer campaigns at all", () => {
    expect(sumRetainerPerCycle([])).toBe(0);
    expect(sumRetainerPerCycle([{ id: "camp1" }])).toBe(0);
  });
});
