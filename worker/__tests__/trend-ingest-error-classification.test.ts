/**
 * trend-ingest job-failure classifier (`classifyTrendIngestError`, extracted
 * from the inline `mapError` in worker/trend-ingest.ts).
 *
 * Regression origin (scrape-402 follow-up, verifier finding on PR #1102):
 * this classifier's bare-429 regex —
 * `/rate.?limit|429|too many requests/i` — carried an UNGUARDED `429`
 * alternative, the exact same substring-match bug
 * `lib/scrape/scrape-alert-severity.ts` was fixed for in PR #1102 (a
 * confirmed production case: the Instagram user id in
 * "Looter2 /user-feeds failed (id=34296334179, status=402): …" contains
 * "429" at offset 88, so a genuine 402 billing outage got filed as routine
 * SCRAPE_RATE_LIMITED WARN throttling). trend-ingest maintained a SECOND,
 * independent copy of that same unsafe check rather than reusing the already-
 * hardened one — this suite proves the duplication is now collapsed to the
 * one shared, digit-boundary-safe `mentionsHttpCode` implementation.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

// The module constructs a BullMQ Worker and registers a repeatable job at
// import time; neither is under test here, so both are stubbed to no-ops —
// mirrors worker/__tests__/trend-ingest-freshness.test.ts's own setup.
vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Job: class {},
}));
vi.mock("@/lib/queue", () => ({
  trendIngestQueue: {
    add: vi.fn().mockResolvedValue(undefined),
    getRepeatableJobs: vi.fn().mockResolvedValue([]),
    removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
}));
vi.mock("@/lib/inspiration/ingest", () => ({ ingestNiche: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideoMetric: { aggregate: vi.fn() },
    niche: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
    resolveAlert: vi.fn(),
  }),
);

import {
  classifyTrendIngestError,
  trendIngestRepeatableRegistration,
} from "@/worker/trend-ingest";
import { ALERT_CODES } from "@/lib/alerts/registry";

describe("classifyTrendIngestError", () => {
  it("classifies an explicit rate-limit message as SCRAPE_RATE_LIMITED/WARN", () => {
    expect(classifyTrendIngestError(new Error("rate limited"))).toEqual({
      code: ALERT_CODES.SCRAPE_RATE_LIMITED,
      severity: "WARN",
    });
    expect(
      classifyTrendIngestError(new Error("too many requests")),
    ).toEqual({
      code: ALERT_CODES.SCRAPE_RATE_LIMITED,
      severity: "WARN",
    });
  });

  it("classifies a standalone HTTP 429 as SCRAPE_RATE_LIMITED/WARN", () => {
    expect(
      classifyTrendIngestError(new Error("Request failed with status 429")),
    ).toEqual({ code: ALERT_CODES.SCRAPE_RATE_LIMITED, severity: "WARN" });
    expect(
      classifyTrendIngestError(new Error("HTTP 429 Too Many Requests")),
    ).toEqual({ code: ALERT_CODES.SCRAPE_RATE_LIMITED, severity: "WARN" });
  });

  // The confirmed production trap: an Instagram user id containing "429" as
  // embedded digits must NOT masquerade as a rate limit.
  const PROD_402_MESSAGE =
    "Looter2 /user-feeds failed (id=34296334179, status=402): Request failed with status code 402";

  it("the id `34296334179` really does contain the substring `429` (the trap this guards against)", () => {
    expect(PROD_402_MESSAGE).toContain("34296334179");
    expect(/429/.test(PROD_402_MESSAGE)).toBe(true);
  });

  it("does NOT classify a 402 billing error whose id happens to contain '429' as a rate limit", () => {
    const out = classifyTrendIngestError(new Error(PROD_402_MESSAGE));
    expect(out).toBeUndefined();
  });

  it("a bare id containing '429' with no rate-limit wording is never misclassified", () => {
    const out = classifyTrendIngestError(
      new Error("Looter2 /post failed (id=34296334179): socket hang up"),
    );
    expect(out).toBeUndefined();
  });

  it("an unrelated failure returns undefined (falls through to the ERROR default)", () => {
    expect(
      classifyTrendIngestError(new Error("ECONNRESET")),
    ).toBeUndefined();
    expect(
      classifyTrendIngestError(new Error("Unexpected token in JSON")),
    ).toBeUndefined();
  });
});

/**
 * ⛳ WAIT FOR THE MODULE'S OWN BOOT WORK BEFORE RUNNING ANYTHING.
 *
 * Importing `@/worker/trend-ingest` starts its repeatable registration, which
 * console.logs when it settles. Unawaited, that log can land while vitest is
 * closing the worker:
 *
 *   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
 *   "onUserConsoleLog" was pending
 *
 * — ZERO failed tests and exit 1, which the push gate correctly refuses. It is
 * a race, so it surfaces on whichever importing file loses it; that is why
 * every importer gets this, not just the one that happened to fail. These two
 * files were MISSED by the first pass because they import via the `@/worker/…`
 * alias rather than a relative path, and the fix scanned only relative imports.
 *
 * Not a sleep: the promise IS the work, so awaiting it is deterministic.
 */
beforeAll(async () => {
  await trendIngestRepeatableRegistration;
});
