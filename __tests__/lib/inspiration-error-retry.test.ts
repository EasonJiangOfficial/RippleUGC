/**
 * Tests for the inspiration-refresh same-day ERROR-RETRY decision — FIX 4
 * (inspiration-scrape-retry branch).
 *
 * THE BUG this guards against: the unified refresh-orchestrator tick shares
 * ONE heartbeat (`refresh-orchestrator`) between auto-refresh-views AND
 * inspiration-refresh (see worker/refresh-orchestrator-tick.ts). Before this
 * fix, an errored tick (say inspiration-refresh's enqueue threw) stamped that
 * SHARED heartbeat's `lastRunAt` to today regardless of status, and
 * `shouldRunAutoRefresh`'s "already ran today (ok OR error)" gate then
 * blocked EVERY later same-day tick — including a fresh attempt at
 * inspiration-refresh — until tomorrow. That gate is intentionally UNCHANGED
 * for the heavy, rate-limited auto-refresh-views job (see
 * lib/auto-refresh-schedule.ts's own "no same-day retry storm" test).
 *
 * `decideInspirationErrorRetry` is a SEPARATE, additive decision inspiration-
 * refresh's own run-tracking (the `inspiration-scraper` heartbeat) feeds,
 * evaluated ONLY when the main orchestrator gate has already said "skip —
 * already ran today". It must:
 *   - run a bounded same-day retry when inspiration's own last attempt today
 *     errored,
 *   - NEVER re-run once inspiration has SUCCEEDED today (no double-running a
 *     successful day),
 *   - stop after INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS same-day retries (no
 *     hot-loop on a persistent failure).
 */
import { describe, it, expect } from "vitest";
import {
  decideInspirationErrorRetry,
  INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS,
  type InspirationErrorRetryDecision,
} from "@/lib/inspiration-error-retry";

const at = (iso: string) => new Date(iso);

function input(overrides: {
  now: Date;
  lastRunAt: Date | null;
  lastStatus?: "ok" | "error" | "running" | null;
  errorRetryCount?: number;
}) {
  return {
    now: overrides.now,
    lastRunAt: overrides.lastRunAt,
    lastStatus: overrides.lastStatus ?? null,
    errorRetryCount: overrides.errorRetryCount ?? 0,
  };
}

describe("decideInspirationErrorRetry — the missed-catch-up bug (THE fix)", () => {
  it("RUNS an error-retry when today's morning run ERRORED (the exact reported bug)", () => {
    const d = decideInspirationErrorRetry(
      input({
        now: at("2026-07-21T07:00:00Z"),
        lastRunAt: at("2026-07-21T06:03:00Z"),
        lastStatus: "error",
        errorRetryCount: 0,
      }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: true,
      reason: "error-retry",
      attempt: 1,
    });
  });

  it("increments the attempt number across successive same-day retries", () => {
    const d = decideInspirationErrorRetry(
      input({
        now: at("2026-07-21T09:00:00Z"),
        lastRunAt: at("2026-07-21T08:00:00Z"),
        lastStatus: "error",
        errorRetryCount: 1,
      }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: true,
      reason: "error-retry",
      attempt: 2,
    });
  });
});

describe("decideInspirationErrorRetry — never double-runs a successful day", () => {
  it("does NOT retry once today's run already SUCCEEDED", () => {
    const d = decideInspirationErrorRetry(
      input({
        now: at("2026-07-21T09:00:00Z"),
        lastRunAt: at("2026-07-21T06:03:00Z"),
        lastStatus: "ok",
        errorRetryCount: 0,
      }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: false,
      reason: "not-errored-today",
    });
  });

  it("does NOT retry when there is no heartbeat at all today", () => {
    const d = decideInspirationErrorRetry(
      input({ now: at("2026-07-21T09:00:00Z"), lastRunAt: null }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: false,
      reason: "not-errored-today",
    });
  });

  it("does NOT retry when the last error was on a DIFFERENT (earlier) UTC day", () => {
    const d = decideInspirationErrorRetry(
      input({
        now: at("2026-07-21T09:00:00Z"),
        lastRunAt: at("2026-07-20T06:03:00Z"),
        lastStatus: "error",
        errorRetryCount: 2,
      }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: false,
      reason: "not-errored-today",
    });
  });

  it("treats an unresolved 'running' status conservatively — does NOT retry (avoids overlapping a still-in-flight attempt)", () => {
    const d = decideInspirationErrorRetry(
      input({
        now: at("2026-07-21T09:00:00Z"),
        lastRunAt: at("2026-07-21T08:59:00Z"),
        lastStatus: "running",
        errorRetryCount: 0,
      }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: false,
      reason: "not-errored-today",
    });
  });
});

describe("decideInspirationErrorRetry — bounded retries (no hot-loop on a persistent failure)", () => {
  it(`allows exactly up to INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS (${INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS}) same-day retries`, () => {
    const last = decideInspirationErrorRetry(
      input({
        now: at("2026-07-21T12:00:00Z"),
        lastRunAt: at("2026-07-21T11:00:00Z"),
        lastStatus: "error",
        errorRetryCount: INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS - 1,
      }),
    );
    expect(last).toEqual<InspirationErrorRetryDecision>({
      run: true,
      reason: "error-retry",
      attempt: INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS,
    });
  });

  it("STOPS retrying once the cap is reached — no hot-loop on a persistent failure", () => {
    const d = decideInspirationErrorRetry(
      input({
        now: at("2026-07-21T13:00:00Z"),
        lastRunAt: at("2026-07-21T12:00:00Z"),
        lastStatus: "error",
        errorRetryCount: INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS,
      }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: false,
      reason: "retries-exhausted",
    });
  });

  it("MUTATION SMOKE: an errorRetryCount far past the cap still reads as exhausted, not a crash/negative-run", () => {
    const d = decideInspirationErrorRetry(
      input({
        now: at("2026-07-21T20:00:00Z"),
        lastRunAt: at("2026-07-21T19:00:00Z"),
        lastStatus: "error",
        errorRetryCount: 999,
      }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: false,
      reason: "retries-exhausted",
    });
  });
});

describe("decideInspirationErrorRetry — UTC day-boundary correctness", () => {
  it("resets across a UTC midnight rollover — a NEW day's before-window tick is not treated as a leftover retry", () => {
    // Yesterday errored + exhausted retries; today the caller wouldn't even
    // call this function until the main orchestrator gate reports something
    // OTHER than "already-ran-today" — but as a defensive boundary check,
    // this function itself must not mistake yesterday's error for today's.
    const d = decideInspirationErrorRetry(
      input({
        now: at("2026-07-22T00:05:00Z"),
        lastRunAt: at("2026-07-21T23:50:00Z"),
        lastStatus: "error",
        errorRetryCount: INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS,
      }),
    );
    expect(d).toEqual<InspirationErrorRetryDecision>({
      run: false,
      reason: "not-errored-today",
    });
  });
});
