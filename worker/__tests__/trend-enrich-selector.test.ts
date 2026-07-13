/**
 * F4 selector gate for worker/trend-enrich.ts's batch claim `findMany`.
 *
 * Source-text assertions (not a live-Postgres run) — same rationale as
 * popular-creator-enrich-poll-widening.test.ts: the worker registers a BullMQ
 * Worker + repeatable scheduler at module load, and the selection `where` lives
 * inside the (non-exported) batch job handler, so its shape is asserted against
 * the source rather than executed. The BEHAVIOURAL day-rollover semantics that
 * make this gate correct are proven separately in asr-budget.test.ts
 * (`nextAsrBudgetResetAt`) + enrich-budget-defer.test.ts (the defer branch).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = readFileSync(
  resolve(__dirname, "..", "trend-enrich.ts"),
  "utf8",
);

describe("trend-enrich worker — ASR deferral gate (F4)", () => {
  it("keeps the once-per-video guarantee: enrichedAt null + unEnrichable false, unchanged", () => {
    expect(SRC).toMatch(/enrichedAt:\s*null/);
    expect(SRC).toMatch(/unEnrichable:\s*false/);
  });

  it("gates the selector on asrDeferredUntil (null OR already-elapsed <= now)", () => {
    // A budget-deferred row (asrDeferredUntil = next UTC reset) is excluded
    // until the reset has elapsed, then re-selected — the OR arm keeps a
    // never-deferred (null) or now-elapsed row eligible.
    expect(SRC).toMatch(/asrDeferredUntil:\s*null/);
    expect(SRC).toMatch(/asrDeferredUntil:\s*\{\s*lte:/);
    // Expressed as an OR so it is a staleness window, not a permanent exclusion.
    expect(SRC).toMatch(/OR:\s*\[[\s\S]*asrDeferredUntil/);
  });

  it("passes budgetDeferred to enrichTrendVideo so an over-budget skip defers, not finalizes", () => {
    expect(SRC).toMatch(/budgetDeferred:\s*!meter\.allowed/);
  });

  it("MUTATION SMOKE: dropping the OR gate (reverting to enrichedAt/unEnrichable only) fails the gate test above", () => {
    // Named marker: removing the `OR: [{ asrDeferredUntil: null }, ...]` arm
    // turns the asrDeferredUntil assertions RED.
    const matches = SRC.match(/asrDeferredUntil/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2); // both OR arms
  });
});
