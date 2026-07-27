/**
 * The backfill's two safety properties: it STOPS at its daily budget, and it
 * RESUMES rather than restarting.
 *
 * Both are ultimately statements about a shared, metered resource. tiktok-api23
 * is capped at 6,000 calls/day and live scraping already burns ~950–1,050 of
 * them; a backfill that silently exhausted the day's quota would break trending
 * ingest and creator refreshes for every user. So "stops cleanly" is not a
 * nicety here, it is the whole licence to run the thing at all.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/queue", () => ({
  enqueueVideoMirrorWarm: vi.fn(async () => true),
  enqueueVideoMirror: vi.fn(async () => true),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const { resolveRunBudget, planWarmBackfill } = await import(
  "@/lib/inspiration/warm-mirror-backfill"
);
const { EXPECTED_CALLS_PER_TIKTOK_WARM } = await import(
  "@/lib/inspiration/warm-mirror"
);
const { shouldWarmMirror, WARM_MIRROR_FAILURE_COOLDOWN_MS } = await import(
  "@/lib/inspiration/video-mirror"
);

const WARM_CEILING = 2700; // 45% of the 6,000/day default.

describe("resolveRunBudget — stops at the daily budget", () => {
  it("spends only what is left under the warm ceiling", () => {
    const b = resolveRunBudget({ warmCeiling: WARM_CEILING, spentToday: 1031 });
    expect(b.headroom).toBe(1669);
    expect(b.budget).toBe(1669);
    expect(b.exhausted).toBe(false);
  });

  it("reports exhausted — and offers ZERO budget — once the ceiling is reached", () => {
    const b = resolveRunBudget({ warmCeiling: WARM_CEILING, spentToday: 2700 });
    expect(b.headroom).toBe(0);
    expect(b.budget).toBe(0);
    expect(b.exhausted).toBe(true);
  });

  it("never goes negative when the ceiling has been overshot", () => {
    const b = resolveRunBudget({ warmCeiling: WARM_CEILING, spentToday: 5000 });
    expect(b.headroom).toBe(0);
    expect(b.budget).toBe(0);
    expect(b.exhausted).toBe(true);
  });

  it("--budget can only ever SHRINK a run, never grow it past the ceiling", () => {
    // The operator asks for 10,000 calls on a day with 1,669 left.
    const b = resolveRunBudget({
      warmCeiling: WARM_CEILING,
      spentToday: 1031,
      requestedBudget: 10_000,
    });
    // Clamped. There is no flag that spends into the bulk band.
    expect(b.budget).toBe(1669);

    const smaller = resolveRunBudget({
      warmCeiling: WARM_CEILING,
      spentToday: 1031,
      requestedBudget: 400,
    });
    expect(smaller.budget).toBe(400);
  });

  it("leaves the bulk band and interactive reserve untouched by construction", () => {
    // A run that spends its ENTIRE allowance still stops at 2,700 of 6,000.
    const b = resolveRunBudget({ warmCeiling: WARM_CEILING, spentToday: 0 });
    const maxTotalSpendAfterRun = 0 + b.budget;
    expect(maxTotalSpendAfterRun).toBe(WARM_CEILING);
    expect(maxTotalSpendAfterRun).toBeLessThan(4800); // bulk ceiling
    expect(maxTotalSpendAfterRun).toBeLessThan(6000); // interactive ceiling
  });
});

describe("planWarmBackfill — highest value first, truncate at the tail", () => {
  const eligible = Array.from({ length: 200 }, (_, i) => `row-${i}`);

  it("selects only what the budget affords", () => {
    const plan = planWarmBackfill({ eligible, budget: 320 });
    // 320 / 3.2 = 100 rows.
    expect(plan.selected).toHaveLength(100);
    expect(plan.deferredCount).toBe(100);
    expect(plan.projectedCalls).toBe(320);
  });

  it("truncates the TAIL so the highest-priority rows always run first", () => {
    const plan = planWarmBackfill({ eligible, budget: 32 });
    expect(plan.selected).toEqual([
      "row-0", "row-1", "row-2", "row-3", "row-4",
      "row-5", "row-6", "row-7", "row-8", "row-9",
    ]);
  });

  it("selects nothing when the budget is exhausted", () => {
    const plan = planWarmBackfill({ eligible, budget: 0 });
    expect(plan.selected).toHaveLength(0);
    expect(plan.projectedCalls).toBe(0);
    expect(plan.deferredCount).toBe(200);
  });

  it("honours an explicit --limit tighter than the budget", () => {
    const plan = planWarmBackfill({ eligible, budget: 10_000, limit: 5 });
    expect(plan.selected).toHaveLength(5);
  });

  it("the projected spend of a full-allowance run never exceeds the budget", () => {
    for (const budget of [1, 32, 320, 1669, 2700]) {
      const plan = planWarmBackfill({ eligible: Array(10_000).fill("r"), budget });
      expect(plan.projectedCalls).toBeLessThanOrEqual(budget);
    }
  });

  it("Tier 1 (52 rows) costs a rounding error against one day's allowance", () => {
    const tier1 = Array.from({ length: 52 }, (_, i) => `t1-${i}`);
    const plan = planWarmBackfill({ eligible: tier1, budget: 1669 });
    expect(plan.selected).toHaveLength(52);
    expect(plan.projectedCalls).toBe(Math.ceil(52 * EXPECTED_CALLS_PER_TIKTOK_WARM));
    expect(plan.projectedCalls).toBeLessThan(200);
  });
});

describe("resumability — a re-run continues, it does not restart", () => {
  interface Row {
    id: string;
    mirroredVideoKey: string | null;
    videoMirrorAttemptedAt: Date | null;
    videoMirrorWarmAttemptedAt: Date | null;
  }

  function cold(id: string): Row {
    return {
      id,
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: null,
      videoMirrorWarmAttemptedAt: null,
    };
  }

  it("a second run skips everything the first run mirrored", () => {
    const now = Date.now();
    const corpus: Row[] = Array.from({ length: 100 }, (_, i) => cold(`v${i}`));

    // Run 1: budget affords 30 rows.
    const run1 = planWarmBackfill({
      eligible: corpus.filter((r) => shouldWarmMirror(r, now)),
      budget: 96,
    });
    expect(run1.selected).toHaveLength(30);

    // The worker mirrors 28 and fails 2 (a realistic ~6% failure rate).
    for (const r of run1.selected.slice(0, 28)) r.mirroredVideoKey = `key/${r.id}`;
    for (const r of run1.selected.slice(28)) {
      r.videoMirrorWarmAttemptedAt = new Date(now);
    }

    // Run 2, same day, fresh budget: the 28 mirrored rows are gone from the
    // eligible set, and so are the 2 that just failed.
    const eligible2 = corpus.filter((r) => shouldWarmMirror(r, now));
    expect(eligible2).toHaveLength(70);
    for (const r of run1.selected) {
      expect(eligible2).not.toContain(r);
    }

    const run2 = planWarmBackfill({ eligible: eligible2, budget: 96 });
    expect(run2.selected).toHaveLength(30);
    // Zero overlap — no work is redone and no call is re-spent.
    const overlap = run2.selected.filter((r) => run1.selected.includes(r));
    expect(overlap).toHaveLength(0);
  });

  it("does NOT re-burn calls on a row that failed, until the warm cooldown lapses", () => {
    const now = Date.now();
    const failed = cold("v1");
    failed.videoMirrorWarmAttemptedAt = new Date(now);

    expect(shouldWarmMirror(failed, now)).toBe(false);
    expect(
      planWarmBackfill({
        eligible: [failed].filter((r) => shouldWarmMirror(r, now)),
        budget: 1000,
      }).selected,
    ).toHaveLength(0);

    // A week later it is worth one more try.
    const later = now + WARM_MIRROR_FAILURE_COOLDOWN_MS;
    expect(shouldWarmMirror(failed, later)).toBe(true);
  });

  it("converges: repeated runs eventually exhaust the corpus and then cost nothing", () => {
    const now = Date.now();
    const corpus: Row[] = Array.from({ length: 100 }, (_, i) => cold(`v${i}`));
    let totalCalls = 0;
    let runs = 0;

    for (; runs < 20; runs++) {
      const eligible = corpus.filter((r) => shouldWarmMirror(r, now));
      if (eligible.length === 0) break;
      const plan = planWarmBackfill({ eligible, budget: 96 });
      if (plan.selected.length === 0) break;
      totalCalls += plan.projectedCalls;
      for (const r of plan.selected) r.mirroredVideoKey = `key/${r.id}`;
    }

    expect(corpus.every((r) => r.mirroredVideoKey !== null)).toBe(true);
    // 100 rows at 3.2 calls each, and not a call more — no row mirrored twice.
    expect(totalCalls).toBeLessThanOrEqual(Math.ceil(100 * EXPECTED_CALLS_PER_TIKTOK_WARM));

    // A further run after convergence selects nothing at all.
    const after = planWarmBackfill({
      eligible: corpus.filter((r) => shouldWarmMirror(r, now)),
      budget: 1000,
    });
    expect(after.selected).toHaveLength(0);
    expect(after.projectedCalls).toBe(0);
  });
});
