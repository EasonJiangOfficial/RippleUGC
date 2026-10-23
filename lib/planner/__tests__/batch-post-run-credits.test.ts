// @vitest-environment jsdom
/**
 * ⛳ THE WRITER'S HALF OF THE STALE-BALANCE BUG (2026-09-06).
 *
 * Owner, after scheduling a boosted post: *"when I scheduled a boosted post why
 * didnt it charge me the credits, it didnt take it away"*. It HAD charged them
 * — `CreditLedgerEntry` DEBIT `PREMIUM_POST` −2.00, `balanceAfter` 498.00 — and
 * the sidebar still read 500, because `CREDITS_CHANGED_EVENT` was dispatched
 * from exactly ONE place in the whole app: the return leg of BUYING credits.
 * Every SPEND was silent, so no readout ever heard about a debit.
 *
 * `SidebarCredits.test.tsx` pins the READER (a readout that hears the event
 * re-reads). This pins a WRITER: a real spend path fires it. `runBatchPost` is
 * the cheapest one to drive honestly — its transport is an injected
 * `deps.fetch`, so the assertion is against the real run and not a mock of it.
 * Without the fix every case below fails, because nothing dispatched at all.
 *
 * ⚠️ THIS DOES NOT TEST THE ANIMATION. Firing the event is a different fact
 * from tweening the figure, and merging the two would let one pass for the
 * other.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { runBatchPost, type BatchPostRunItem, type BatchPostTargets } from "@/lib/planner/batch-post-run";
import { CREDITS_CHANGED_EVENT } from "@/components/credits/credits-changed";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";

function item(ref: string, over: Partial<BatchPostRunItem> = {}): BatchPostRunItem {
  return {
    ref,
    source: "upload",
    filename: `${ref}.mp4`,
    description: "",
    scheduledAt: "2026-09-01T09:00:00.000Z",
    file: new File(["x"], `${ref}.mp4`),
    ...over,
  } as BatchPostRunItem;
}

const TARGETS: BatchPostTargets = {
  // Four platform targets — the fan-out the owner's own charge was priced on:
  // `PREMIUM_POST` is 0.5 credits PER PLATFORM at rate table v3, so four is
  // 2.00 credits, which is exactly the ledger row they reported.
  accountIds: ["a1", "a2", "a3", "a4"],
  premiumRail: true,
};

function deps(fetchImpl: typeof fetch): BatchRunDeps {
  return {
    uploadVideo: vi.fn(async (f: File) => ({ videoId: `v-${f.name}` })),
    fetch: fetchImpl,
    isCancelled: () => false,
  };
}

const created = (status = 201) =>
  vi.fn(async () => Response.json({ id: "post-1" }, { status })) as unknown as typeof fetch;

/** Counts `ripple:credits-changed` for the length of one test. */
function listen(): { count: () => number; stop: () => void } {
  let n = 0;
  const on = () => {
    n += 1;
  };
  window.addEventListener(CREDITS_CHANGED_EVENT, on);
  return { count: () => n, stop: () => window.removeEventListener(CREDITS_CHANGED_EVENT, on) };
}

afterEach(() => vi.restoreAllMocks());

describe("runBatchPost announces that credits moved", () => {
  it("fires once when the run scheduled something", async () => {
    const heard = listen();
    try {
      const res = await runBatchPost({
        items: [item("r1")],
        targets: TARGETS,
        batchRunId: "run-1",
        deps: deps(created()),
      });
      expect(res.outcomes.every((o) => o.status === "planned")).toBe(true);
      expect(heard.count()).toBe(1);
    } finally {
      heard.stop();
    }
  });

  it("fires ONCE for a whole batch, not once per item", async () => {
    // N events means N `GET /api/credits/balance` round trips to paint N
    // intermediate figures nobody asked for, on the same rail this module
    // already paces its own requests against. A readout only needs telling
    // that the number moved.
    const heard = listen();
    try {
      const res = await runBatchPost({
        items: Array.from({ length: 8 }, (_, i) => item(`r${i}`)),
        targets: TARGETS,
        batchRunId: "run-1",
        deps: deps(created()),
      });
      expect(res.outcomes).toHaveLength(8);
      expect(heard.count()).toBe(1);
    } finally {
      heard.stop();
    }
  });

  it("⛔ SPENDS NOTHING, SAYS NOTHING — a 402 batch never fires", async () => {
    // A refusal moved no money. Firing would spend a round trip to re-learn the
    // number already on screen, and repaint a figure that did not change.
    const heard = listen();
    try {
      const res = await runBatchPost({
        items: [item("r1"), item("r2")],
        targets: TARGETS,
        batchRunId: "run-1",
        deps: deps(
          vi.fn(async () =>
            Response.json({ error: "You need 2 more credits." }, { status: 402 }),
          ) as unknown as typeof fetch,
        ),
      });
      expect(res.outcomes.every((o) => o.status === "failed")).toBe(true);
      expect(heard.count()).toBe(0);
    } finally {
      heard.stop();
    }
  });

  it("fires on UNKNOWN_COMMIT — the request very probably charged", async () => {
    // The one case where staying quiet is the WORSE guess: the post went out
    // and we never heard back, so it was most likely created and charged. A
    // rail left holding its old number there tells the creator nothing was
    // spent, which is the exact sentence this whole fix exists to stop.
    const heard = listen();
    try {
      const res = await runBatchPost({
        items: [item("r1")],
        targets: TARGETS,
        batchRunId: "run-1",
        deps: deps(
          vi.fn(async () => {
            throw new Error("connection reset");
          }) as unknown as typeof fetch,
        ),
      });
      expect(res.outcomes[0]).toMatchObject({ status: "failed", code: "UNKNOWN_COMMIT" });
      expect(heard.count()).toBe(1);
    } finally {
      heard.stop();
    }
  });
});
