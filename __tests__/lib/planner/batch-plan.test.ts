/**
 * BATCH PLANNING — the pure rules.
 *
 * These are the failure modes, not the happy path. Every `describe` below names
 * a way the batch could take money it should not, lose rows it should not, or
 * tell the creator something that is not true.
 */
import { describe, it, expect } from "vitest";

import {
  DEFAULT_BATCH_INTERVAL_HOURS,
  MAX_BATCH_INTERVAL_HOURS,
  MAX_BATCH_ITEMS,
  MIN_BATCH_INTERVAL_HOURS,
  RETRYABLE_FAILURE_CODES,
  allocateDayCap,
  batchPremiumCostNote,
  batchSummaryLine,
  dayCapMessage,
  evaluateBatchPremium,
  resolveRowDeal,
  retryableRefs,
  spreadSchedule,
  summarizeBatch,
  type BatchFailureCode,
  type BatchOutcome,
} from "@/lib/planner/batch-plan";
import { PREMIUM_RAIL_CREDIT_COST, type PremiumRailGate } from "@/lib/plan/premium-rail";

/**
 * ⛳ THE 1-PLATFORM, BOOSTED CASE — WHICH IS WHAT EVERY CASE BELOW ALREADY WAS.
 *
 * `evaluateBatchPremium` gained two REQUIRED arguments (2026-08-15): the
 * PLATFORM count and the campaign's BOOSTED state. Both used to be silently
 * defaulted inside the function — `platformCount = 1` quoted a third of a
 * 3-platform bill, and `campaignBoosted = true` defaulted an entitlement ON.
 *
 * ⛔ THIS FILE IS NOT INVALIDATED BY THAT, IT IS PINNED BY IT. Its subject is
 * the BATCH ARITHMETIC (N rows, one balance) and every case here was already
 * running at exactly these two values — implicitly, via the defaults. Naming
 * them makes that explicit instead of deleting the coverage. The per-platform
 * price and the un-boosted refusal are pinned separately, in
 * lib/planner/__tests__/batch-premium-platform-price.test.ts.
 */
const batchOffer = (g: PremiumRailGate | null, n: number) =>
  evaluateBatchPremium(g, n, 1, true);

// ─── Fixtures ───────────────────────────────────────────────────────────────

/** A PRO creator on a deployment whose handoff Sheet IS configured. */
function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 100,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

const planned = (ref: string): BatchOutcome => ({
  ref,
  status: "planned",
  postId: `post-${ref}`,
});

const failed = (ref: string, code: BatchFailureCode): BatchOutcome => ({
  ref,
  status: "failed",
  phase: "plan",
  code,
  message: "nope",
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a plain batch cannot be quoted a price — the silent-charge guard", () => {
  it("quotes NOTHING when no item is marked premium, however large the batch", () => {
    const offer = batchOffer(gate(), 0);
    expect(offer.offered).toBe(true);
    if (!offer.offered) return;
    expect(offer.totalCredits).toBe(0);
    expect(offer.shortfallCredits).toBe(0);
    expect(offer.blocked).toBeNull();
  });

  it("renders NO credit sentence for an unmarked batch of twenty", () => {
    // The owner's rule, verbatim: "A batch of 20 plain rows must not silently
    // charge." Nothing on screen may imply otherwise.
    expect(batchPremiumCostNote(batchOffer(gate(), 0))).toBeNull();
  });

  it("renders NO credit sentence on a plan outside the credit system (spec Q8)", () => {
    const offer = batchOffer(
      gate({ creditMetered: false, balanceCredits: 0 }),
      20,
    );
    expect(offer.offered).toBe(true);
    if (!offer.offered) return;
    expect(offer.creditMetered).toBe(false);
    expect(offer.totalCredits).toBe(0);
    expect(batchPremiumCostNote(offer)).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the premium total is the BATCH's, not one post's", () => {
  it("multiplies: 20 premium rows cost 20x the per-post price", () => {
    const offer = batchOffer(gate({ balanceCredits: 1000 }), 20);
    expect(offer.offered).toBe(true);
    if (!offer.offered) return;
    expect(offer.perPostCredits).toBe(PREMIUM_RAIL_CREDIT_COST);
    expect(offer.totalCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 20);
  });

  it("⛳ BLOCKS a 20-row premium batch the creator can only afford ONE of", () => {
    // THE BUG THIS FILE EXISTS FOR. `evaluatePremiumRailOffer` prices ONE post,
    // so a creator holding exactly the single-post price passes it — and would
    // be shown a green control for a batch costing twenty times that.
    const balance = PREMIUM_RAIL_CREDIT_COST; // affords exactly one
    const offer = batchOffer(gate({ balanceCredits: balance }), 20);

    expect(offer.offered).toBe(true);
    if (!offer.offered) return;
    expect(offer.blocked?.reason).toBe("INSUFFICIENT_CREDITS");
    expect(offer.shortfallCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 19);
    // And the sentence names the TOTAL, so "top up" is an actionable amount.
    expect(offer.blocked?.detail).toContain(String(PREMIUM_RAIL_CREDIT_COST * 20));
  });

  it("allows the batch when the balance covers the WHOLE total", () => {
    const offer = batchOffer(
      gate({ balanceCredits: PREMIUM_RAIL_CREDIT_COST * 20 }),
      20,
    );
    expect(offer.offered).toBe(true);
    if (!offer.offered) return;
    expect(offer.blocked).toBeNull();
    expect(offer.shortfallCredits).toBe(0);
  });

  it("the cost note quotes ONE total, before anything is committed", () => {
    const note = batchPremiumCostNote(
      batchOffer(gate({ balanceCredits: 1000 }), 20),
    );
    expect(note).toContain("20");
    expect(note).toContain(String(PREMIUM_RAIL_CREDIT_COST * 20));
    // "charged when each one goes out" — a batch row is targetless and
    // unenqueued, so nothing is debited at commit. Saying otherwise would be
    // the opposite lie to the one above.
    expect(note).toMatch(/goes out/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the two HIDE conditions are delegated, never re-derived", () => {
  it("hides while the gate is still loading", () => {
    expect(batchOffer(null, 20)).toEqual({
      offered: false,
      reason: "LOADING",
    });
  });

  it("hides for a tier the partner does not serve", () => {
    const offer = batchOffer(gate({ planEligible: false }), 20);
    expect(offer).toEqual({ offered: false, reason: "PLAN_INELIGIBLE" });
  });

  it("hides when this deployment cannot reach the partner at all", () => {
    // `resolvePublishRouting` silently downgrades here, so an offered control
    // would mark twenty rows premium and deliver twenty ordinary API posts.
    const offer = batchOffer(gate({ railAvailable: false }), 20);
    expect(offer).toEqual({ offered: false, reason: "RAIL_UNAVAILABLE" });
  });

  it("a hidden offer has no cost sentence at any count", () => {
    for (const g of [
      null,
      gate({ planEligible: false }),
      gate({ railAvailable: false }),
    ]) {
      expect(batchPremiumCostNote(batchOffer(g, 20))).toBeNull();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("an operator freeze outranks the balance", () => {
  it("reports ACCOUNT_FROZEN even when the balance covers the total", () => {
    const offer = batchOffer(
      gate({ accountStatus: "FROZEN", balanceCredits: 10_000 }),
      20,
    );
    expect(offer.offered).toBe(true);
    if (!offer.offered) return;
    expect(offer.blocked?.reason).toBe("ACCOUNT_FROZEN");
    // "Top up" would be the wrong instruction — a frozen account cannot spend
    // credits it already holds.
    expect(offer.blocked?.detail).not.toMatch(/top up/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the day cap truncates the batch — it never refuses it", () => {
  it("plans the first N that fit and defers the rest, IN ORDER", () => {
    const { allowed, denied } = allocateDayCap({ count: 20, remaining: 17 });
    expect(allowed).toHaveLength(17);
    expect(denied).toEqual([17, 18, 19]);
    // Predictable, not a lottery: it is a prefix.
    expect(allowed[0]).toBe(0);
    expect(allowed[16]).toBe(16);
  });

  it("keeps every item when the whole batch fits", () => {
    const { allowed, denied } = allocateDayCap({ count: 20, remaining: 40 });
    expect(allowed).toHaveLength(20);
    expect(denied).toEqual([]);
  });

  it("denies EVERYTHING at zero remaining, and reports each one", () => {
    const { allowed, denied } = allocateDayCap({ count: 3, remaining: 0 });
    expect(allowed).toEqual([]);
    expect(denied).toEqual([0, 1, 2]);
  });

  it("a NEGATIVE remaining denies everything rather than wrapping", () => {
    // Reachable: another path (a Drive watch import) can push the day's count
    // past the limit between the read and the batch. A `Math.min(count,
    // remaining)` without the floor would produce a negative allowedCount and
    // an allowed list that silently swallowed the denials.
    const { allowed, denied } = allocateDayCap({ count: 5, remaining: -3 });
    expect(allowed).toEqual([]);
    expect(denied).toHaveLength(5);
  });

  it("an uncapped plan (Infinity) allows the whole batch", () => {
    const { allowed, denied } = allocateDayCap({ count: 50, remaining: Infinity });
    expect(allowed).toHaveLength(50);
    expect(denied).toEqual([]);
  });

  it("the deferral message names the limit and says to come back tomorrow", () => {
    const msg = dayCapMessage(40);
    expect(msg).toContain("40");
    expect(msg).toMatch(/tomorrow/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("spreading N rows over time", () => {
  it("steps by the interval, starting at the start", () => {
    const times = spreadSchedule({
      startISO: "2026-09-01T09:00:00.000Z",
      intervalHours: 2,
      count: 3,
    });
    expect(times).toEqual([
      "2026-09-01T09:00:00.000Z",
      "2026-09-01T11:00:00.000Z",
      "2026-09-01T13:00:00.000Z",
    ]);
  });

  it("never stacks every row on one instant, even at interval 0", () => {
    // Twenty rows on one timestamp is twenty rows the creator now has to
    // re-time by hand — the exact chore the batch removes.
    const times = spreadSchedule({
      startISO: "2026-09-01T09:00:00.000Z",
      intervalHours: 0,
      count: 4,
    });
    expect(new Set(times).size).toBe(4);
    const step =
      new Date(times[1]).getTime() - new Date(times[0]).getTime();
    expect(step).toBe(MIN_BATCH_INTERVAL_HOURS * 3_600_000);
  });

  it("clamps an absurd interval rather than parking rows in the year 3000", () => {
    const times = spreadSchedule({
      startISO: "2026-09-01T09:00:00.000Z",
      intervalHours: 10_000,
      count: 2,
    });
    const step = new Date(times[1]).getTime() - new Date(times[0]).getTime();
    expect(step).toBe(MAX_BATCH_INTERVAL_HOURS * 3_600_000);
  });

  it("falls back to the default for a NaN interval", () => {
    const times = spreadSchedule({
      startISO: "2026-09-01T09:00:00.000Z",
      intervalHours: Number.NaN,
      count: 2,
    });
    const step = new Date(times[1]).getTime() - new Date(times[0]).getTime();
    expect(step).toBe(DEFAULT_BATCH_INTERVAL_HOURS * 3_600_000);
  });

  it("returns [] rather than throwing on a malformed start", () => {
    // It runs in a render path; a throw there is a blank screen.
    expect(
      spreadSchedule({ startISO: "not a date", intervalHours: 2, count: 3 }),
    ).toEqual([]);
    expect(
      spreadSchedule({ startISO: "2026-09-01T09:00:00.000Z", intervalHours: 2, count: 0 }),
    ).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("what a retry re-runs", () => {
  const outcomes: BatchOutcome[] = [
    planned("a"),
    failed("b", "UPLOAD_FAILED"),
    failed("c", "RATE_LIMITED"),
    failed("d", "DAY_CAP_REACHED"),
    failed("e", "CANCELLED"),
    failed("f", "ROW_FAILED"),
    failed("g", "DRIVE_IMPORT_FAILED"),
  ];

  it("⛳ NEVER re-runs a row that succeeded — that would mint a second row", () => {
    expect(retryableRefs(outcomes)).not.toContain("a");
  });

  it("excludes a day-cap deferral: retrying now re-fails until midnight", () => {
    expect(retryableRefs(outcomes)).not.toContain("d");
  });

  it("excludes a cancellation — the creator chose it", () => {
    expect(retryableRefs(outcomes)).not.toContain("e");
  });

  it("includes every failure a retry could actually fix", () => {
    expect([...retryableRefs(outcomes)].sort()).toEqual(["b", "c", "f", "g"]);
  });

  it("the retryable set is a CODE set, so rewording a message cannot change it", () => {
    // ⚠️ `UNKNOWN_COMMIT` JOINED THIS SET IN 2026-08 (Codex HIGH) AND IS THE
    // ONE MEMBER THAT IS NOT SAFE ON ITS OWN. Every other code means nothing
    // was created, so a retry is trivially harmless. That one means the request
    // MAY have committed, and it is only retryable because both bulk routes now
    // recognise a replayed `(userId, batchRunId, ref)` and return the original
    // row instead of creating a second (lib/idempotency/batch-operations.ts).
    // If that mechanism is ever removed, this member must go with it.
    expect([...RETRYABLE_FAILURE_CODES].sort()).toEqual([
      "DRIVE_IMPORT_FAILED",
      "RATE_LIMITED",
      "ROW_FAILED",
      "UNKNOWN_COMMIT",
      "UPLOAD_FAILED",
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the summary tells the truth about a partial batch", () => {
  it("counts planned, failed and retryable separately", () => {
    const s = summarizeBatch([
      planned("a"),
      planned("b"),
      failed("c", "ROW_FAILED"),
      failed("d", "DAY_CAP_REACHED"),
    ]);
    // Still an exact-shape assertion, widened for the editor-handoff counters
    // added in 2026-08 — and asserting they are ZERO for a batch that marked
    // nothing is the point: the plain batch's summary is unchanged.
    expect(s).toEqual({
      total: 4,
      planned: 2,
      failed: 2,
      retryable: 1,
      editsCreated: 0,
      editsFailed: 0,
    });
  });

  it("never reads as a success when anything failed", () => {
    const line = batchSummaryLine(
      summarizeBatch([planned("a"), failed("b", "ROW_FAILED")]),
    );
    expect(line).toContain("1 of 2 planned");
    expect(line).toContain("1 failed");
  });

  it("says so plainly when nothing landed", () => {
    expect(
      batchSummaryLine(summarizeBatch([failed("a", "ROW_FAILED")])),
    ).toMatch(/None planned/i);
  });

  it("says so plainly when everything landed", () => {
    expect(batchSummaryLine(summarizeBatch([planned("a"), planned("b")]))).toBe(
      "All 2 planned.",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("bounds", () => {
  it("the batch cap matches the only other bulk path in the product", () => {
    // POST /api/videos/from-drive-batch is `.max(50)`. A creator who can select
    // 50 files there must not be told a different number here.
    expect(MAX_BATCH_ITEMS).toBe(50);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ THE ROW-DEAL RESOLVER — one rule, both batch flows and the route
// ═══════════════════════════════════════════════════════════════════════════
// Three copies of `item.campaignId ?? batchCampaignId` used to live in the two
// run modules and `POST /api/posts/batch-plan`, and every one of them collapsed
// "the creator picked No UGC Deal" into "the creator picked nothing" — because
// `??` only skips null/undefined and the surrounding `x ? {…} : {}` spreads
// dropped the falsy sentinel before `??` ever saw it.
//
// Why that is an approval bug and not a cosmetic one: `postNeedsApproval`
// (lib/approval/gate.ts) takes its BRAND branch whenever a brand-owned campaign
// is attached, and that branch reads `campaign.requireApproval` and never the
// creator's own `creatorRequireApproval`. A row wrongly carrying the batch's
// brand deal is gated by a flag its creator does not control.
describe("resolveRowDeal — absence and an explicit no-deal are different answers", () => {
  it("undefined means FOLLOW THE BATCH", () => {
    expect(resolveRowDeal(undefined, "camp-1")).toBe("camp-1");
  });

  it("⛳ null means NO DEAL, and the batch's does not leak back in", () => {
    expect(resolveRowDeal(null, "camp-1")).toBeNull();
  });

  it("an id of its own beats the batch's", () => {
    expect(resolveRowDeal("camp-2", "camp-1")).toBe("camp-2");
  });

  it("no batch deal either way is still null, never undefined", () => {
    expect(resolveRowDeal(undefined, undefined)).toBeNull();
    expect(resolveRowDeal(undefined, null)).toBeNull();
    expect(resolveRowDeal(null, undefined)).toBeNull();
  });
});
