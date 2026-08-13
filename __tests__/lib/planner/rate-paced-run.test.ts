/**
 * `runRatePaced` — client-side pacing for a per-item request loop that must
 * respect a server rate limit.
 *
 * ═══ THE DEFECT (Codex review finding) ═════════════════════════════════════
 * `BatchPostPanel`'s post-run review-link fetch (owner: *"for the approval
 * thing each public link should display with the files"*) fires ONE
 * `POST /api/posts/[id]/review-link` per planned row, sequentially, with no
 * pacing at all. That route is rate-limited to 30/min
 * (`maxRequests: 30, windowSec: 60`), and a batch holds up to
 * `MAX_BATCH_ITEMS` (50) videos — so a batch above 30 "planned" rows outruns
 * the limit and every row past the 30th gets a 429, silently landing on the
 * row's honest "not yet minted" fallback instead of showing its link.
 *
 * The fix is client-side pacing (never raising the server's limit): send at
 * most `limit` requests per `windowMs`, then wait out the rest of the window
 * before sending more — so the loop can never present the server with more
 * than `limit` requests in any `windowMs` slice.
 */
import { describe, it, expect, vi } from "vitest";
import { runRatePaced } from "@/lib/planner/batch-post-run";

describe("⛳ runRatePaced never exceeds `limit` calls per `windowMs`", () => {
  it("fires every item immediately when the whole batch fits under the limit", async () => {
    const sleep = vi.fn(async () => {});
    const seen: number[] = [];
    await runRatePaced(
      Array.from({ length: 30 }, (_, i) => i),
      async (n) => {
        seen.push(n);
      },
      { limit: 30, windowMs: 60_000, sleep },
    );
    expect(seen).toHaveLength(30);
    // No pause needed — the whole run fit inside one window.
    expect(sleep).not.toHaveBeenCalled();
  });

  it("⛳ a batch ABOVE the limit waits out the window before the 31st call", async () => {
    // This is the exact shape of the defect: 35 rows, a 30/60s server budget.
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const calledAt: number[] = [];
    await runRatePaced(
      Array.from({ length: 35 }, (_, i) => i),
      async () => {
        calledAt.push(calledAt.length);
      },
      { limit: 30, windowMs: 60_000, sleep },
    );
    expect(calledAt).toHaveLength(35);
    // The 31st call is gated behind exactly one wait.
    expect(sleep).toHaveBeenCalledTimes(1);
    // The wait is bounded by the window — never longer than it, never
    // negative (which would mean "no wait at all", reproducing the defect).
    const waited = sleep.mock.calls[0]![0];
    expect(waited).toBeGreaterThan(0);
    expect(waited).toBeLessThanOrEqual(60_000);
  });

  it("a batch of exactly 2x the limit waits exactly once (one window boundary)", async () => {
    const sleep = vi.fn(async () => {});
    await runRatePaced(
      Array.from({ length: 60 }, (_, i) => i),
      async () => {},
      { limit: 30, windowMs: 60_000, sleep },
    );
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("stops immediately once the signal is aborted — no more work, no more waits", async () => {
    const controller = new AbortController();
    const sleep = vi.fn(async () => {});
    let calls = 0;
    await runRatePaced(
      Array.from({ length: 35 }, (_, i) => i),
      async () => {
        calls += 1;
        if (calls === 5) controller.abort();
      },
      { limit: 30, windowMs: 60_000, sleep, signal: controller.signal },
    );
    expect(calls).toBe(5);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("one item's worker throwing does not stop the rest — matches the loop's own best-effort catch", async () => {
    const sleep = vi.fn(async () => {});
    const seen: number[] = [];
    await runRatePaced(
      [1, 2, 3],
      async (n) => {
        seen.push(n);
        if (n === 2) throw new Error("boom");
      },
      { limit: 30, windowMs: 60_000, sleep },
    );
    expect(seen).toEqual([1, 2, 3]);
  });
});
