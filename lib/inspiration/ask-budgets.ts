/**
 * Ask research-agent timing budgets — the CLIENT-SAFE copy.
 *
 * WHY THIS FILE EXISTS
 * ────────────────────
 * The authoritative budgets live in `worker/inspiration-ask.ts`, which
 * exports them (`LLM_TIMEOUT_MS`, `LLM_TIMEOUT_WEB_MS`,
 * `LINK_RESOLUTION_BUDGET_MS`, `LOCK_SLACK_MS`,
 * `INSPIRATION_ASK_LOCK_DURATION_MS`). That module cannot be imported from a
 * browser bundle: it imports `bullmq` and `@/lib/prisma` at the top level and
 * constructs a `Worker` as a module side effect. So the panel needs its own
 * copy of the numbers, and this module — which imports NOTHING — is it.
 *
 * A duplicated constant with no guard is exactly how the bug this file was
 * created to fix (a 3-minute client poll deadline against an 18-minute worker
 * lock) came back. `lib/inspiration/__tests__/ask-budgets.test.ts` imports the
 * REAL worker module and asserts every mirrored value here is bit-for-bit
 * equal to the worker's, and that the poll deadline still covers the lock
 * duration. If you change a budget on the worker, that test fails until you
 * change it here too. Do not delete it, and do not relax it to a range.
 *
 * NOTHING may be imported into this file. A single `@/lib/prisma` (or
 * anything that transitively reaches it) re-arms the exact problem.
 */

/** Mirror of the worker's `LINK_RESOLUTION_BUDGET_MS` — 4 min. */
export const ASK_LINK_RESOLUTION_BUDGET_MS = 4 * 60 * 1000;

/** Mirror of the worker's `LLM_TIMEOUT_MS` (non-web tiers) — 8 min. */
export const ASK_LLM_TIMEOUT_MS = 8 * 60 * 1000;

/** Mirror of the worker's `LLM_TIMEOUT_WEB_MS` (generative/web tier) — 12 min. */
export const ASK_LLM_TIMEOUT_WEB_MS = 12 * 60 * 1000;

/** Mirror of the worker's `LOCK_SLACK_MS` — 2 min. */
export const ASK_LOCK_SLACK_MS = 2 * 60 * 1000;

/**
 * Mirror of the worker's `ASK_MAX_LLM_ROUNDS` — the most LLM HTTP round trips
 * one ask may cost. 2 since the `propose_planner_rows` tool loop shipped
 * (2026-08-16): the model answers with a function call, the worker executes
 * it, and the model is called again to write the final answer.
 */
export const ASK_MAX_LLM_ROUNDS = 2;

/**
 * Mirror of the worker's `INSPIRATION_ASK_LOCK_DURATION_MS` — 30 min, and
 * derived here the same way (as a sum of named parts) so a change to any one
 * part flows through instead of drifting against a hand-copied literal.
 *
 * This is the real upper bound on how long an ask can legitimately still be
 * running: the queue is `concurrency: 1`, so a job holds its lock for at most
 * this long before BullMQ considers it stalled.
 *
 * ⚠️ It was 18 min — one LLM round — until the tool loop. The
 * `* ASK_MAX_LLM_ROUNDS` factor is the whole point of that change: a two-round
 * job that outlives the lock is marked stalled and REDELIVERED, and the whole
 * conversation is paid for twice. The panel's poll deadline is derived from
 * this constant, so it moved with it rather than being re-guessed.
 */
export const ASK_WORKER_LOCK_DURATION_MS =
  ASK_LINK_RESOLUTION_BUDGET_MS +
  ASK_MAX_LLM_ROUNDS * ASK_LLM_TIMEOUT_WEB_MS +
  ASK_LOCK_SLACK_MS;

/**
 * Slack on top of the worker's lock duration before the client stops
 * watching: covers the gap between the row being written `done` and the next
 * poll landing, plus Vercel/network latency. Small on purpose — past the lock
 * duration the job is stalled, not slow, and the panel's timeout copy already
 * tells the user the answer will show up in History either way.
 */
export const ASK_POLL_GRACE_MS = 30 * 1000;

/**
 * How long the client keeps polling before it stops watching. MUST be >= the
 * worker lock duration: below it, the panel gives up on an ask that is still
 * running and (before this was fixed) invited a "try again" that created a
 * second row, a second job, a second metered LLM call, and burned another of
 * the 10 hourly slots — for an answer that had already been paid for.
 */
export const ASK_POLL_DEADLINE_MS =
  ASK_WORKER_LOCK_DURATION_MS + ASK_POLL_GRACE_MS;

/**
 * Poll cadence. A flat 1.5s across an 18-minute deadline is ~740 requests for
 * ONE answer, so the interval steps down as the wait gets long: an ask that
 * has already run five minutes is not about to finish within 1.5s.
 *
 *  - 0–60s      → 1500ms  (a lookup-tier ask really can land here)
 *  - 60s–5min   → 5000ms
 *  - >5min      → 10000ms
 *
 * Total requests across the full deadline: ~40 + ~48 + ~81 ≈ 169.
 */
export const ASK_POLL_FAST_INTERVAL_MS = 1500;
export const ASK_POLL_FAST_WINDOW_MS = 60 * 1000;
export const ASK_POLL_MEDIUM_INTERVAL_MS = 5 * 1000;
export const ASK_POLL_MEDIUM_WINDOW_MS = 5 * 60 * 1000;
export const ASK_POLL_SLOW_INTERVAL_MS = 10 * 1000;

/** Interval to wait before the next poll, given how long the ask has run. */
export function askPollIntervalMs(elapsedMs: number): number {
  if (elapsedMs < ASK_POLL_FAST_WINDOW_MS) return ASK_POLL_FAST_INTERVAL_MS;
  if (elapsedMs < ASK_POLL_MEDIUM_WINDOW_MS) return ASK_POLL_MEDIUM_INTERVAL_MS;
  return ASK_POLL_SLOW_INTERVAL_MS;
}

/**
 * How many CONSECUTIVE failed polls are tolerated before the client stops
 * watching. One dropped request, a 502 from the edge, or a JSON parse blip
 * must not throw away a multi-minute, already-billed answer — the old loop
 * gave up on the first one. A successful poll resets the counter, so this is
 * a "the connection is really gone" signal, not a cumulative error budget.
 *
 * Status codes that mean the row is unreachable rather than the network being
 * flaky (401/403 — session gone; 404 — row deleted) are terminal immediately;
 * see `isTerminalAskPollStatus`.
 */
export const ASK_POLL_MAX_CONSECUTIVE_FAILURES = 4;

/** Poll responses whose status means retrying can never help. */
export function isTerminalAskPollStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 404;
}
