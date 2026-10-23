/**
 * Drift guard: `lib/inspiration/ask-budgets.ts` (client-safe) vs
 * `worker/inspiration-ask.ts` (authoritative).
 *
 * The Ask panel cannot import the worker module — it pulls in `bullmq` and
 * `@/lib/prisma` and constructs a `Worker` as a module side effect, none of
 * which can ship to a browser bundle. So the budgets are duplicated, and this
 * test is the only thing standing between that duplication and the bug it
 * caused: the client's poll deadline was 3 minutes while the worker's lock
 * duration was 18, so a typical generative ask "timed out" in the UI, told
 * the user to try again, and a retry created a NEW row + NEW job (`jobId` is
 * per-row, so there is no dedupe) — a second full-price metered call and a
 * second of the 10 hourly slots consumed, for an answer that had already been
 * paid for and would land minutes later.
 *
 * If you change a budget on the worker, this test fails until ask-budgets.ts
 * is updated to match. That failure is the point. Do NOT relax an equality
 * here into a range to make a worker change land.
 *
 * Importing the worker module needs the same stub set the worker's own suite
 * uses (see worker/__tests__/inspiration-ask.test.ts) so nothing connects to
 * Redis, Postgres, or the alerting pipeline at import time.
 */
import { describe, it, expect, vi } from "vitest";
import {
  ASK_LINK_RESOLUTION_BUDGET_MS,
  ASK_LLM_TIMEOUT_MS,
  ASK_LLM_TIMEOUT_WEB_MS,
  ASK_LOCK_SLACK_MS,
  ASK_MAX_LLM_ROUNDS,
  ASK_WORKER_LOCK_DURATION_MS,
  ASK_POLL_DEADLINE_MS,
  ASK_POLL_GRACE_MS,
  ASK_POLL_FAST_INTERVAL_MS,
  ASK_POLL_FAST_WINDOW_MS,
  ASK_POLL_MEDIUM_INTERVAL_MS,
  ASK_POLL_MEDIUM_WINDOW_MS,
  ASK_POLL_SLOW_INTERVAL_MS,
  ASK_POLL_MAX_CONSECUTIVE_FAILURES,
  askPollIntervalMs,
  isTerminalAskPollStatus,
} from "@/lib/inspiration/ask-budgets";

vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Queue: class {
    add = vi.fn();
  },
}));

vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
  getRedisConnection: () => ({}),
}));

vi.mock("@/lib/alerts/wrappers", () => ({
  withWorkerAlerts: (_cfg: unknown, fn: unknown) => fn,
  attachWorkerEventAlerts: vi.fn(),
}));

vi.mock("@/lib/alerts/registry", () => ({
  ALERT_SOURCES: { INSPIRATION_ASK: "worker/inspiration-ask" },
  ALERT_CODES: { PROVIDER_RATE_LIMITED: "PROVIDER_RATE_LIMITED" },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { trendAskQuery: { findUnique: vi.fn(), update: vi.fn() } },
}));

vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: { add: vi.fn() },
}));

describe("ask-budgets — worker drift guard", () => {
  it("mirrors every worker budget bit-for-bit", async () => {
    const worker = await import("@/worker/inspiration-ask");

    expect(ASK_LINK_RESOLUTION_BUDGET_MS).toBe(worker.LINK_RESOLUTION_BUDGET_MS);
    expect(ASK_LLM_TIMEOUT_MS).toBe(worker.LLM_TIMEOUT_MS);
    expect(ASK_LLM_TIMEOUT_WEB_MS).toBe(worker.LLM_TIMEOUT_WEB_MS);
    expect(ASK_LOCK_SLACK_MS).toBe(worker.LOCK_SLACK_MS);
    expect(ASK_MAX_LLM_ROUNDS).toBe(worker.ASK_MAX_LLM_ROUNDS);
    expect(ASK_WORKER_LOCK_DURATION_MS).toBe(
      worker.INSPIRATION_ASK_LOCK_DURATION_MS,
    );
  });

  it("keeps the client poll deadline at or beyond the worker lock duration (the money bug)", async () => {
    const worker = await import("@/worker/inspiration-ask");

    expect(ASK_POLL_DEADLINE_MS).toBeGreaterThanOrEqual(
      worker.INSPIRATION_ASK_LOCK_DURATION_MS,
    );
    // ...and specifically past it, not merely equal — a poll landing exactly
    // at the lock boundary would still miss a row written in that last tick.
    expect(ASK_POLL_GRACE_MS).toBeGreaterThan(0);
    expect(ASK_POLL_DEADLINE_MS).toBeGreaterThan(
      worker.INSPIRATION_ASK_LOCK_DURATION_MS,
    );
  });

  it("derives the lock duration from named parts, not a copied literal", () => {
    expect(ASK_WORKER_LOCK_DURATION_MS).toBe(
      ASK_LINK_RESOLUTION_BUDGET_MS +
        ASK_MAX_LLM_ROUNDS * ASK_LLM_TIMEOUT_WEB_MS +
        ASK_LOCK_SLACK_MS,
    );
  });

  /**
   * ⛳ THE TOOL-LOOP REGRESSION, PINNED (2026-08-16).
   *
   * The `propose_planner_rows` loop made an ask cost up to TWO metered LLM
   * calls, each with its own `AbortSignal.timeout`. The lock duration was
   * derived from ONE. A job that outlives its lock is marked stalled by BullMQ
   * and REDELIVERED — the whole conversation paid for a second time, and a
   * third at `attempts: 2` (lib/queue.ts). This asserts the relationship, not
   * the number, so raising a per-round timeout later still cannot re-arm it.
   */
  it("covers EVERY LLM round the worker may spend, not just one", async () => {
    const worker = await import("@/worker/inspiration-ask");

    const worstCaseWork =
      worker.LINK_RESOLUTION_BUDGET_MS +
      worker.ASK_MAX_LLM_ROUNDS * worker.LLM_TIMEOUT_WEB_MS;

    expect(worker.ASK_MAX_LLM_ROUNDS).toBeGreaterThanOrEqual(2);
    expect(worker.INSPIRATION_ASK_LOCK_DURATION_MS).toBeGreaterThan(
      worstCaseWork,
    );
    expect(
      worker.INSPIRATION_ASK_LOCK_DURATION_MS - worstCaseWork,
    ).toBeGreaterThanOrEqual(worker.LOCK_SLACK_MS);
  });
});

describe("askPollIntervalMs — backoff", () => {
  it("polls fast for the first minute, then steps down twice", () => {
    expect(askPollIntervalMs(0)).toBe(ASK_POLL_FAST_INTERVAL_MS);
    expect(askPollIntervalMs(ASK_POLL_FAST_WINDOW_MS - 1)).toBe(
      ASK_POLL_FAST_INTERVAL_MS,
    );
    expect(askPollIntervalMs(ASK_POLL_FAST_WINDOW_MS)).toBe(
      ASK_POLL_MEDIUM_INTERVAL_MS,
    );
    expect(askPollIntervalMs(ASK_POLL_MEDIUM_WINDOW_MS - 1)).toBe(
      ASK_POLL_MEDIUM_INTERVAL_MS,
    );
    expect(askPollIntervalMs(ASK_POLL_MEDIUM_WINDOW_MS)).toBe(
      ASK_POLL_SLOW_INTERVAL_MS,
    );
    expect(askPollIntervalMs(ASK_POLL_DEADLINE_MS)).toBe(
      ASK_POLL_SLOW_INTERVAL_MS,
    );
  });

  it("is monotonically non-decreasing in elapsed time", () => {
    let prev = 0;
    for (let t = 0; t <= ASK_POLL_DEADLINE_MS; t += 5000) {
      const interval = askPollIntervalMs(t);
      expect(interval).toBeGreaterThanOrEqual(prev);
      prev = interval;
    }
  });

  it("keeps the full-deadline request count well under the old flat-1.5s cost", () => {
    let elapsed = 0;
    let requests = 0;
    while (elapsed < ASK_POLL_DEADLINE_MS) {
      elapsed += askPollIntervalMs(elapsed);
      requests++;
    }
    const flatCost = Math.ceil(ASK_POLL_DEADLINE_MS / ASK_POLL_FAST_INTERVAL_MS);
    expect(requests).toBeLessThan(flatCost / 4);
    expect(requests).toBeLessThan(250);
  });
});

describe("poll failure tolerance", () => {
  it("tolerates several consecutive blips before giving up", () => {
    expect(ASK_POLL_MAX_CONSECUTIVE_FAILURES).toBeGreaterThanOrEqual(3);
    expect(ASK_POLL_MAX_CONSECUTIVE_FAILURES).toBeLessThanOrEqual(5);
  });

  it("treats only unreachable-row statuses as immediately terminal", () => {
    for (const status of [401, 403, 404]) {
      expect(isTerminalAskPollStatus(status)).toBe(true);
    }
    for (const status of [0, 408, 429, 500, 502, 503, 504]) {
      expect(isTerminalAskPollStatus(status)).toBe(false);
    }
  });
});
