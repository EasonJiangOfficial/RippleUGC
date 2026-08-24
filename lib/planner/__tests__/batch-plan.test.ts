/**
 * The pure batch-planning rules: the whole-batch gate, and the spread.
 *
 * These pin the properties the feature is FOR, not the implementation:
 *   - 50 succeed and 51 are refused AS ONE THING;
 *   - the day cap refuses the WHOLE batch with a shortfall, never partially;
 *   - a refusal names ONE reason, and assembly problems are reported LAST;
 *   - the spread lands rows on distinct, increasing instants across days.
 */
import { describe, it, expect } from "vitest";
import {
  evaluateBatchPlan,
  spreadSchedule,
  resolveRowDeal,
  retryableRefs,
  newBatchRunId,
  MAX_BATCH_ITEMS,
  MIN_BATCH_INTERVAL_HOURS,
  MAX_BATCH_INTERVAL_HOURS,
  RETRYABLE_FAILURE_CODES,
  type BatchOutcome,
} from "@/lib/planner/batch-plan";

/** N staged items, each carrying a video unless told otherwise. */
function items(n: number, hasVideo = true) {
  return Array.from({ length: n }, (_, i) => ({ ref: `item-${i}`, hasVideo }));
}

const UNCAPPED = { remainingPostsToday: null };

describe("evaluateBatchPlan — the size bound", () => {
  it("allows exactly MAX_BATCH_ITEMS", () => {
    const offer = evaluateBatchPlan(UNCAPPED, items(MAX_BATCH_ITEMS));
    expect(offer.offered).toBe(true);
    expect(offer.offered && offer.blocked).toBeNull();
    expect(offer.offered && offer.itemCount).toBe(50);
  });

  it("refuses MAX_BATCH_ITEMS + 1 AS ONE THING, naming how many to take out", () => {
    const offer = evaluateBatchPlan(UNCAPPED, items(MAX_BATCH_ITEMS + 1));
    expect(offer.offered).toBe(true);
    // ONE reason for the WHOLE batch — not 51 verdicts, not a per-item list.
    expect(offer.offered && offer.blocked?.reason).toBe("TOO_MANY_ITEMS");
    expect(offer.offered && offer.blocked?.detail).toContain("Take out 1");
  });

  it("an empty tray is mid-flow, not a refusal", () => {
    const offer = evaluateBatchPlan(UNCAPPED, []);
    expect(offer.offered && offer.blocked).toBeNull();
  });

  it("fails CLOSED while the gate is unknown", () => {
    const offer = evaluateBatchPlan(null, items(3));
    expect(offer.offered).toBe(false);
    expect(offer.offered === false && offer.reason).toBe("GATE_UNKNOWN");
  });
});

describe("evaluateBatchPlan — the day cap refuses the WHOLE batch", () => {
  it("refuses all ten when only three fit, and never plans a prefix", () => {
    const offer = evaluateBatchPlan({ remainingPostsToday: 3 }, items(10));
    expect(offer.offered).toBe(true);
    expect(offer.offered && offer.blocked?.reason).toBe("DAILY_POST_CAP");
    // ⛳ THE SHORTFALL IS THE POINT. The creator is told to take out 7 — they
    // are never handed 3 committed rows and 7 refusals after one press.
    expect(offer.offered && offer.shortfallPosts).toBe(7);
    expect(offer.offered && offer.blocked?.detail).toContain("Take out 7");
    expect(offer.offered && offer.videoCount).toBe(10);
  });

  it("says so plainly when nothing is left today", () => {
    const offer = evaluateBatchPlan({ remainingPostsToday: 0 }, items(4));
    expect(offer.offered && offer.blocked?.reason).toBe("DAILY_POST_CAP");
    expect(offer.offered && offer.blocked?.detail).toContain(
      "used all of today's posts",
    );
  });

  it("an over-cap negative remainder denies everything rather than wrapping", () => {
    const offer = evaluateBatchPlan({ remainingPostsToday: -5 }, items(2));
    expect(offer.offered && offer.shortfallPosts).toBe(2);
    expect(offer.offered && offer.blocked?.reason).toBe("DAILY_POST_CAP");
  });

  it("an uncapped plan never hits the cap", () => {
    const offer = evaluateBatchPlan(UNCAPPED, items(50));
    expect(offer.offered && offer.shortfallPosts).toBe(0);
    expect(offer.offered && offer.blocked).toBeNull();
  });

  it("⛳ VIDEOLESS ROWS COST NO QUOTA — fifty of them pass a zero allowance", () => {
    // countPostsCreatedToday counts rows with videoId NOT NULL, so a batch of
    // empty planning rows is free. Charging them would invent a rule main does
    // not have — see POST /api/posts/draft.
    const offer = evaluateBatchPlan(
      { remainingPostsToday: 0 },
      items(50, false),
    );
    expect(offer.offered && offer.videoCount).toBe(0);
    expect(offer.offered && offer.blocked).toBeNull();
  });

  it("charges only the items that carry a video, in a mixed batch", () => {
    const mixed = [...items(3, true), ...items(7, false)].map((it, i) => ({
      ...it,
      ref: `mixed-${i}`,
    }));
    const offer = evaluateBatchPlan({ remainingPostsToday: 3 }, mixed);
    expect(offer.offered && offer.itemCount).toBe(10);
    expect(offer.offered && offer.videoCount).toBe(3);
    expect(offer.offered && offer.blocked).toBeNull();
  });
});

describe("evaluateBatchPlan — ORDER IS THE CONTRACT", () => {
  it("⛳ reports the DAY CAP, not the size, when a batch busts both", () => {
    // 51 items AND no room today. A quantitative blocker must never be hidden
    // behind a fixable assembly slip: taking one item out does not help a
    // creator who has zero posts left, and telling them to would be a lie.
    const offer = evaluateBatchPlan({ remainingPostsToday: 0 }, items(51));
    expect(offer.offered && offer.blocked?.reason).toBe("DAILY_POST_CAP");
  });

  it("reports the size, not duplicate refs, when a batch busts both", () => {
    const tooMany = items(60).map((it) => ({ ...it, ref: "same" }));
    const offer = evaluateBatchPlan(UNCAPPED, tooMany);
    expect(offer.offered && offer.blocked?.reason).toBe("TOO_MANY_ITEMS");
  });

  it("catches two items filed under one ref", () => {
    const offer = evaluateBatchPlan(UNCAPPED, [
      { ref: "a", hasVideo: true },
      { ref: "a", hasVideo: true },
    ]);
    expect(offer.offered && offer.blocked?.reason).toBe("DUPLICATE_REFS");
  });
});

describe("spreadSchedule", () => {
  it("spreads N rows across days with no two on the same instant", () => {
    const out = spreadSchedule({
      startISO: "2026-09-01T09:00:00.000Z",
      intervalHours: 8,
      count: 9,
    });
    expect(out).toHaveLength(9);
    expect(new Set(out).size).toBe(9);
    // Strictly increasing.
    const times = out.map((s) => new Date(s).getTime());
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i]).toBeGreaterThan(times[i - 1]);
    }
    // 9 rows at 8h apart from 09:00 lands on four calendar days — the whole
    // point of a spread is that a batch is not one day's worth of posts.
    const days = new Set(out.map((s) => s.slice(0, 10)));
    expect(days.size).toBe(4);
    expect(out[0]).toBe("2026-09-01T09:00:00.000Z");
    expect(out[3]).toBe("2026-09-02T09:00:00.000Z");
  });

  it("⛳ a zero interval is CLAMPED, never stacked on one instant", () => {
    const out = spreadSchedule({
      startISO: "2026-09-01T09:00:00.000Z",
      intervalHours: 0,
      count: 50,
    });
    expect(new Set(out).size).toBe(50);
    const step =
      new Date(out[1]).getTime() - new Date(out[0]).getTime();
    expect(step).toBe(MIN_BATCH_INTERVAL_HOURS * 3_600_000);
  });

  it("clamps a negative and an absurd interval to the bounds", () => {
    const low = spreadSchedule({
      startISO: "2026-09-01T09:00:00.000Z",
      intervalHours: -12,
      count: 2,
    });
    expect(new Date(low[1]).getTime() - new Date(low[0]).getTime()).toBe(
      MIN_BATCH_INTERVAL_HOURS * 3_600_000,
    );
    const high = spreadSchedule({
      startISO: "2026-09-01T09:00:00.000Z",
      intervalHours: 10_000,
      count: 2,
    });
    expect(new Date(high[1]).getTime() - new Date(high[0]).getTime()).toBe(
      MAX_BATCH_INTERVAL_HOURS * 3_600_000,
    );
  });

  it("returns [] rather than throwing on junk", () => {
    expect(
      spreadSchedule({ startISO: "not a date", intervalHours: 4, count: 3 }),
    ).toEqual([]);
    expect(
      spreadSchedule({
        startISO: "2026-09-01T09:00:00.000Z",
        intervalHours: 4,
        count: 0,
      }),
    ).toEqual([]);
    expect(
      spreadSchedule({
        startISO: "2026-09-01T09:00:00.000Z",
        intervalHours: 4,
        count: 2.5,
      }),
    ).toEqual([]);
  });
});

describe("resolveRowDeal", () => {
  it("an ABSENT row deal follows the batch", () => {
    expect(resolveRowDeal(undefined, "camp-1")).toBe("camp-1");
  });

  it("⛳ an EXPLICIT null is a CHOICE and the batch's deal never leaks back in", () => {
    // The approval bug this exists to stop: a brand-owned batch deal landing on
    // a row the creator said "No UGC Deal" for flips postNeedsApproval onto its
    // BRAND branch, away from the creator's own hold.
    expect(resolveRowDeal(null, "brand-camp")).toBeNull();
  });

  it("a row's own deal wins, and there is only ever one no-deal shape", () => {
    expect(resolveRowDeal("camp-2", "camp-1")).toBe("camp-2");
    expect(resolveRowDeal(undefined, undefined)).toBeNull();
  });
});

describe("retryableRefs", () => {
  const outcomes: BatchOutcome[] = [
    { ref: "ok", status: "planned", postId: "p1" },
    { ref: "replayed", status: "planned", postId: "p2", replayed: true },
    {
      ref: "dropped",
      status: "failed",
      phase: "source",
      code: "UPLOAD_FAILED",
      message: "x",
    },
    {
      ref: "capped",
      status: "failed",
      phase: "plan",
      code: "DAY_CAP_REACHED",
      message: "x",
    },
    {
      ref: "stopped",
      status: "failed",
      phase: "source",
      code: "CANCELLED",
      message: "x",
    },
    {
      ref: "unknown",
      status: "failed",
      phase: "plan",
      code: "UNKNOWN_COMMIT",
      message: "x",
    },
  ];

  it("re-runs only the retryable failures, and NEVER a planned row", () => {
    expect(retryableRefs(outcomes)).toEqual(["dropped", "unknown"]);
  });

  it("⛳ UNKNOWN_COMMIT is retryable HERE because the claim is a database row", () => {
    // The hand-off flow keeps it un-retryable because it takes no claim. This
    // flow's BatchOperation unique key commits with the row and never expires,
    // so a replay is answered with the original post.
    expect(RETRYABLE_FAILURE_CODES.has("UNKNOWN_COMMIT")).toBe(true);
    // The cap resets at midnight and a refusal re-fails identically: a retry
    // button for either is guaranteed to do nothing.
    expect(RETRYABLE_FAILURE_CODES.has("DAY_CAP_REACHED")).toBe(false);
    expect(RETRYABLE_FAILURE_CODES.has("REFUSED")).toBe(false);
    expect(RETRYABLE_FAILURE_CODES.has("CANCELLED")).toBe(false);
    // Extended from the hand-off vocabulary, not forked.
    expect(RETRYABLE_FAILURE_CODES.has("DRIVE_IMPORT_FAILED")).toBe(true);
    expect(RETRYABLE_FAILURE_CODES.has("RATE_LIMITED")).toBe(true);
  });
});

describe("newBatchRunId", () => {
  it("is fresh per press — a creator staging the same files again wants new rows", () => {
    expect(newBatchRunId()).not.toBe(newBatchRunId());
    expect(newBatchRunId().length).toBeLessThanOrEqual(64);
  });
});
