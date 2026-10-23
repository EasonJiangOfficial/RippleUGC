/**
 * Tests for worker/popular-creator-enrich.ts's poll WHERE clause — PR-A
 * items 3 + 4.
 *
 * Mirrors popular-creator-enrich-filters.test.ts's established pattern
 * (source-text assertions, not a live-Postgres run — see CONCERNS in the
 * PR: the raw $queryRaw SQL text is asserted for shape, not executed
 * against a real database in this suite): the worker registers a BullMQ
 * Worker + repeatable scheduler at module load, which is too noisy for a
 * unit test, and the actual selection logic lives inside a raw SQL
 * template that isn't separately exported.
 *
 * Item 3 — creator scope widened from `pc."isPopular" = true` alone to
 * `(pc."isPopular" = true OR EXISTS (campaign-linked check))`, the SQL
 * mirror of CAMPAIGN_LINKED_INSPIRATION_WHERE
 * (lib/popular-creator-sync.ts). The once-per-video guarantee
 * (`enrichedAt IS NULL AND unEnrichable = false`) must be untouched, and
 * strays (neither popular nor linked) must remain excluded from the
 * DEFAULT poll's creator scope.
 *
 * Item 4 — the previously-decorative `unEnrichableCheckedAt` claim
 * sentinel now actually appears in the WHERE clause of BOTH branches
 * (explicit-videoIds backfill AND the default creator-scope poll).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = readFileSync(
  resolve(__dirname, "..", "popular-creator-enrich.ts"),
  "utf8",
);

// ─── Mocks so the real module can be imported for its exported constants ──
// (verifier round 1 — item 1: the CLAIM_STALE_MS/ENRICH_INTERVAL_MS/
// STALLED_INTERVAL_MS relation is now asserted against the actual exported
// values instead of a doc-comment regex.) Follows the pattern established in
// popular-creator-metric-refresh.test.ts / inspiration-ask.test.ts: stub
// bullmq/redis-connection/alerts/prisma/queue so importing the worker module
// doesn't try to connect to anything real.
vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Job: class {},
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
}));
vi.mock("@/lib/alerts/wrappers", () => ({
  withWorkerAlerts: (_cfg: unknown, fn: unknown) => fn,
  attachWorkerEventAlerts: vi.fn(),
}));
vi.mock("@/lib/alerts/registry", () => ({
  ALERT_SOURCES: { POPULAR_CREATOR_ENRICH: "worker/popular-creator-enrich" },
  ALERT_CODES: {
    ENRICHMENT_BATCH_FAILED: "ENRICHMENT_BATCH_FAILED",
    ASR_FAILED: "ASR_FAILED",
    OPENAI_FAILED: "OPENAI_FAILED",
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      updateMany: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));
vi.mock("@/lib/queue", () => ({
  formatDiscoveryQueue: { add: vi.fn() },
  popularCreatorEnrichQueue: {
    getRepeatableJobs: vi.fn(async () => []),
    removeRepeatableByKey: vi.fn(async () => undefined),
    add: vi.fn(async () => ({ id: "tick" })),
  },
}));
vi.mock("@/lib/inspiration/enrich", () => ({
  enrichVideo: vi.fn(),
  writePublicCreatorVideoEmbedding: vi.fn(),
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  markVideoCompleted: vi.fn(),
  markVideoTerminal: vi.fn(),
  tryTriggerFormatDiscovery: vi.fn(async () => ({ triggered: false })),
}));
vi.mock("@/lib/inspiration/openai", () => ({
  hasOpenAIKey: () => true,
}));
vi.mock("@/lib/inspiration/asr-budget", () => ({
  openAsrMeter: vi.fn(async () => ({
    allowed: true,
    onAsrDuration: () => {},
    settle: async () => {},
  })),
}));
vi.mock("@/lib/inspiration/enrich-error-classifier", () => ({
  classifyEnrichError: vi.fn(() => ({ terminal: false, reason: "" })),
}));

import {
  CLAIM_STALE_MS,
  ENRICH_INTERVAL_MS,
  STALLED_INTERVAL_MS,
  popularCreatorEnrichRepeatableRegistration,
} from "../popular-creator-enrich";

describe("popular-creator-enrich worker — creator scope widening (PR-A item 3)", () => {
  it("retains isPopular = true as one arm of the OR", () => {
    expect(SRC).toMatch(/pc\."isPopular"\s*=\s*true/);
  });

  it("adds an EXISTS clause over RefreshTarget/CampaignRefreshLink/Campaign", () => {
    expect(SRC).toMatch(/EXISTS\s*\(/);
    expect(SRC).toContain('"RefreshTarget" rt');
    expect(SRC).toContain('"CampaignRefreshLink" crl');
    expect(SRC).toContain('"Campaign" c');
    expect(SRC).toMatch(/rt\."publicCreatorId"\s*=\s*pc\.id/);
  });

  it("the campaign-link EXISTS clause requires archivedAt IS NULL AND isMaster = false — mirrors ELIGIBLE_CAMPAIGN_LINK_WHERE", () => {
    expect(SRC).toMatch(/c\."archivedAt"\s+IS\s+NULL/);
    expect(SRC).toMatch(/c\."isMaster"\s*=\s*false/);
  });

  it("ties the SQL to the Prisma predicate name by comment, so the two can't silently drift", () => {
    expect(SRC).toContain("CAMPAIGN_LINKED_INSPIRATION_WHERE");
  });

  it("MUTATION SMOKE: isPopular alone (no OR/EXISTS) would fail this — the widened shape must be present, not the old narrow one", () => {
    // The OLD shape was exactly `AND pc."isPopular" = true` with nothing
    // else following inside that WHERE clause's creator-scope condition.
    // The NEW shape wraps it in a parenthesized OR with an EXISTS arm.
    expect(SRC).toMatch(/AND\s*\(\s*pc\."isPopular"\s*=\s*true\s*\n\s*OR EXISTS/);
  });

  it("keeps the once-per-video guarantee: enrichedAt IS NULL AND unEnrichable = false, unchanged by the scope widening", () => {
    const matches = SRC.match(/pcv\."enrichedAt"\s+IS\s+NULL/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2); // both WHERE branches
    const unenrichableMatches = SRC.match(/pcv\."unEnrichable"\s*=\s*false/g) ?? [];
    expect(unenrichableMatches.length).toBeGreaterThanOrEqual(2);
  });

  it("does NOT widen to stray creators — no unconditional TRUE / removed isPopular check", () => {
    // A stray is neither isPopular nor campaign-linked; the widened clause
    // must still be an AND-gated OR/EXISTS check, not e.g. `AND true` or a
    // bare `INNER JOIN "PublicCreator" pc ...` with no creator-scope
    // condition at all.
    expect(SRC).not.toMatch(/AND\s+true\s*$/m);
    // The default branch must still JOIN PublicCreator to evaluate scope.
    expect(SRC).toContain('INNER JOIN "PublicCreator" pc');
  });
});

describe("popular-creator-enrich worker — claim sentinel enforced (PR-A item 4)", () => {
  it("the WHERE clause now filters on unEnrichableCheckedAt (previously write-only)", () => {
    expect(SRC).toMatch(/pcv\."unEnrichableCheckedAt"\s+IS\s+NULL/);
  });

  it("the sentinel condition is a staleness window, not a permanent exclusion (OR < cutoff)", () => {
    expect(SRC).toMatch(
      /unEnrichableCheckedAt"\s+IS\s+NULL\s*\n?\s*OR pcv\."unEnrichableCheckedAt"\s*</,
    );
  });

  it("CLAIM_STALE_MS sits strictly between the BullMQ stalledInterval and the tick interval (verifier round 1, item 1a)", () => {
    // Real relation assertions against the actual exported values — not a
    // doc-comment regex. STALLED_INTERVAL_MS < CLAIM_STALE_MS <
    // ENRICH_INTERVAL_MS is the whole guarantee: below the tick interval so
    // the transient-retry contract holds, above BullMQ's own stalled-job
    // detection so BullMQ can't race a second attempt against a still-alive
    // claim while our sentinel still reads "fresh".
    expect(CLAIM_STALE_MS).toBeGreaterThan(STALLED_INTERVAL_MS);
    expect(CLAIM_STALE_MS).toBeLessThan(ENRICH_INTERVAL_MS);
    // Pin the concrete defaults too, so a future edit that silently changes
    // one constant without checking the relation still gets caught here.
    expect(STALLED_INTERVAL_MS).toBe(10 * 60 * 1000);
    expect(CLAIM_STALE_MS).toBe(12 * 60 * 1000);
    expect(ENRICH_INTERVAL_MS).toBe(15 * 60 * 1000);
  });

  it("MUTATION SMOKE: a CLAIM_STALE_MS below STALLED_INTERVAL_MS (e.g. the old 5min default) would fail the relation assertion above", () => {
    // Documents the mutation this test is designed to catch — see the fix
    // round's mutation smoke (a): flipping the source default to 4 * 60 *
    // 1000 turns the ">" assertion above RED. Nothing to assert here beyond
    // the relation already checked; this test exists as a named marker for
    // reviewers auditing the mutation-smoke claim.
    expect(CLAIM_STALE_MS).toBeGreaterThan(STALLED_INTERVAL_MS);
  });

  it("refreshes the claim sentinel per-video inside the processing loop (verifier round 1, item 1b)", () => {
    expect(SRC).toMatch(
      /Refresh the claim sentinel for THIS row right before processing/,
    );
    expect(SRC).toMatch(/publicCreatorVideo\s*[\s\S]{0,40}\.updateMany\(/);
    expect(SRC).toMatch(/where:\s*\{\s*id:\s*video\.id\s*\}/);
  });

  it("applies the sentinel to BOTH WHERE branches (videoIds backfill AND default poll)", () => {
    const occurrences = (SRC.match(/claimSentinelFragment/g) ?? []).length;
    // Defined once + used at least twice (embedded via template literal in
    // both filterFragment branches).
    expect(occurrences).toBeGreaterThanOrEqual(3);
  });

  it("MUTATION SMOKE: removing the sentinel filter (reverting to write-only) would fail the two tests above", () => {
    // Direct structural check the sentinel constant is actually threaded
    // into the query text, not just declared and unused.
    const claimStaleCutoffUsage = SRC.match(/claimStaleCutoff/g) ?? [];
    expect(claimStaleCutoffUsage.length).toBeGreaterThanOrEqual(2); // declared + interpolated
  });
});

describe("popular-creator-enrich worker — ASR deferral gate (F4)", () => {
  it("gates the poll on asrDeferredUntil (null OR already-elapsed) — a budget-deferred row is excluded until the budget resets", () => {
    expect(SRC).toMatch(/pcv\."asrDeferredUntil"\s+IS\s+NULL/);
    // A staleness window (OR <= cutoff), NOT a permanent exclusion — so the row
    // becomes claimable again once its deferral has elapsed.
    expect(SRC).toMatch(
      /asrDeferredUntil"\s+IS\s+NULL\s*\n?\s*OR pcv\."asrDeferredUntil"\s*<=/,
    );
  });

  it("applies the deferral gate to BOTH WHERE branches (videoIds backfill AND default poll)", () => {
    const occurrences = (SRC.match(/asrDeferralFragment/g) ?? []).length;
    // Defined once + interpolated into both filterFragment branches.
    expect(occurrences).toBeGreaterThanOrEqual(3);
  });

  it("MUTATION SMOKE: removing the deferral gate would fail the two tests above", () => {
    // The cutoff constant must actually be threaded into the query text, not
    // just declared — reverting the gate (no interpolation) turns this RED.
    const cutoffUsage = SRC.match(/asrDeferralCutoff/g) ?? [];
    expect(cutoffUsage.length).toBeGreaterThanOrEqual(2); // declared + interpolated
  });
});

/**
 * ⛳ WAIT FOR THE MODULE'S OWN BOOT WORK BEFORE RUNNING ANYTHING.
 *
 * Importing this worker module starts its repeatable registration, which
 * console.logs when it settles. Unawaited, that log can land while vitest is
 * closing the worker:
 *
 *   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
 *   "onUserConsoleLog" was pending
 *
 * — ZERO failed tests and exit 1, which the push gate correctly refuses. It is
 * a race, so it surfaces on whichever importing file loses it on a busy box;
 * that is why every importer gets this, not just the one that happened to fail.
 *
 * Not a sleep and not a retry: the promise IS the work, so awaiting it is
 * deterministic.
 */
beforeAll(async () => {
  await popularCreatorEnrichRepeatableRegistration;
});
