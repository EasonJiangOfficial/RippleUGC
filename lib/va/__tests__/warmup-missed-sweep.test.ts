/**
 * markMissedWarmupTasks — the worker sweep that makes a silently-skipped warmup
 * PERMANENTLY VISIBLE (ultra-workflow-v2.md §3, Increment 6).
 *
 * These tests drive the sweep against a FAITHFUL in-memory emulation of
 * `prisma.vaWarmupTask.updateMany` that applies the exact same predicate a real
 * Postgres/Prisma `updateMany` would (status equality, `claimedAt: null`,
 * `windowEnd: { lt: now }`). Because the mock is a real filter — not a rubber
 * stamp — a wrong `where` clause in the code (e.g. dropping `claimedAt: null`,
 * using `lte` instead of `lt`, or omitting the `status` guard) makes these
 * assertions FAIL rather than pass. We assert exact surviving statuses AND the
 * exact returned count on every case.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Status = "PENDING" | "DONE" | "MISSED";

/** ScheduledPost.status values relevant to the sweep's relation filter. */
type PostStatus =
  | "PENDING_APPROVAL"
  | "SCHEDULED"
  | "PUBLISHING"
  | "PUBLISHED"
  | "PARTIALLY_PUBLISHED"
  | "FAILED"
  | "CANCELLED"
  | "REJECTED";

interface Row {
  id: string;
  status: Status;
  claimedAt: Date | null;
  completedAt: Date | null;
  windowEnd: Date;
  /** The to-one ScheduledPost relation. Every real task HAS one (required FK). */
  scheduledPost?: { status: PostStatus };
}

const state = vi.hoisted(() => ({ rows: [] as Row[] }));

/**
 * Faithful re-implementation of the subset of Prisma `where` operators the
 * sweep uses. Deliberately generic so it does not encode the code's exact
 * clause — it encodes the DATABASE's semantics.
 */
function matches(row: Row, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    // Relation filter: `scheduledPost: { status: { notIn: [...] } }`. A to-one
    // relation filter is an INNER JOIN constraint — a row survives only if its
    // related ScheduledPost also satisfies the sub-where. Every real task has a
    // required FK to a post; a row that omits it here defaults to a normal
    // publishable post (SCHEDULED) so pre-existing fixtures behave unchanged.
    if (key === "scheduledPost") {
      const rel = row.scheduledPost ?? { status: "SCHEDULED" as PostStatus };
      const sub = cond as Record<string, unknown>;
      for (const [rk, rc] of Object.entries(sub)) {
        const rv = (rel as unknown as Record<string, unknown>)[rk];
        if (
          typeof rc === "object" &&
          rc !== null &&
          "notIn" in (rc as Record<string, unknown>)
        ) {
          const excluded = (rc as { notIn: unknown[] }).notIn;
          if (excluded.includes(rv)) return false;
          continue;
        }
        if (rv !== rc) return false;
      }
      continue;
    }
    const value = (row as unknown as Record<string, unknown>)[key];
    if (cond === null) {
      // `claimedAt: null` → column IS NULL
      if (value !== null) return false;
      continue;
    }
    if (
      typeof cond === "object" &&
      cond !== null &&
      "lt" in (cond as Record<string, unknown>)
    ) {
      const bound = (cond as { lt: Date }).lt;
      // Strict `<` on the Date instant.
      if (!((value as Date) instanceof Date)) return false;
      if (!((value as Date).getTime() < bound.getTime())) return false;
      continue;
    }
    // scalar equality (status)
    if (value !== cond) return false;
  }
  return true;
}

const mockPrisma = vi.hoisted(() => ({
  vaWarmupTask: {
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Partial<Row>;
      }) => {
        let count = 0;
        for (const row of state.rows) {
          if (matches(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { markMissedWarmupTasks } from "@/lib/va/warmup-missed-sweep";

// Fixed sweep instant. Windows are expressed relative to this.
const NOW = new Date("2026-07-08T12:00:00.000Z");
const t = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const MIN = 60_000;

const statusOf = (id: string): Status | undefined =>
  state.rows.find((r) => r.id === id)?.status;

beforeEach(() => {
  vi.clearAllMocks();
  state.rows = [];
});

describe("markMissedWarmupTasks — closed unacked windows become MISSED", () => {
  it("flips a PENDING, unclaimed, window-closed task to MISSED (count 1)", async () => {
    state.rows = [
      {
        id: "closed",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        windowEnd: t(-1 * MIN), // closed 1 min ago
      },
    ];

    const res = await markMissedWarmupTasks(NOW);

    expect(res).toEqual({ missed: 1 });
    expect(statusOf("closed")).toBe("MISSED");
  });

  it("leaves a PENDING task whose window is STILL OPEN untouched", async () => {
    state.rows = [
      {
        id: "open",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        windowEnd: t(+5 * MIN), // closes in 5 min
      },
    ];

    const res = await markMissedWarmupTasks(NOW);

    expect(res).toEqual({ missed: 0 });
    expect(statusOf("open")).toBe("PENDING");
  });

  it("does NOT mark a task whose windowEnd EXACTLY equals now (strict <, off-by-one guard)", async () => {
    state.rows = [
      {
        id: "boundary",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        windowEnd: new Date(NOW.getTime()), // windowEnd === now
      },
    ];

    const res = await markMissedWarmupTasks(NOW);

    // `lt: now` is strict — a window closing at exactly `now` is NOT yet missed.
    expect(res).toEqual({ missed: 0 });
    expect(statusOf("boundary")).toBe("PENDING");
  });

  it("leaves a DONE (completed) task past its window untouched — a finished warmup is never a miss", async () => {
    state.rows = [
      {
        id: "done",
        status: "DONE",
        claimedAt: t(-10 * MIN),
        completedAt: t(-6 * MIN),
        windowEnd: t(-5 * MIN),
      },
    ];

    const res = await markMissedWarmupTasks(NOW);

    expect(res).toEqual({ missed: 0 });
    expect(statusOf("done")).toBe("DONE");
  });

  it("leaves a CLAIMED-but-unfinished (claimedAt set, still PENDING) past-window task PENDING — the VA picked it up, so it is not a silent miss", async () => {
    state.rows = [
      {
        id: "claimed",
        status: "PENDING",
        claimedAt: t(-8 * MIN), // VA claimed it
        completedAt: null,
        windowEnd: t(-3 * MIN), // window has since closed
      },
    ];

    const res = await markMissedWarmupTasks(NOW);

    // Spec: only UNCLAIMED (claimedAt IS NULL) closed windows are missed.
    expect(res).toEqual({ missed: 0 });
    expect(statusOf("claimed")).toBe("PENDING");
  });

  it("does NOT re-touch an already-MISSED task (status guard is PENDING-only)", async () => {
    state.rows = [
      {
        id: "already",
        status: "MISSED",
        claimedAt: null,
        completedAt: null,
        windowEnd: t(-30 * MIN),
      },
    ];

    const res = await markMissedWarmupTasks(NOW);

    expect(res).toEqual({ missed: 0 });
    expect(statusOf("already")).toBe("MISSED");
  });
});

describe("markMissedWarmupTasks — mixed table, exact selectivity", () => {
  beforeEach(() => {
    state.rows = [
      // SHOULD be marked: PENDING, unclaimed, closed
      {
        id: "miss_a",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        windowEnd: t(-20 * MIN),
      },
      {
        id: "miss_b",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        windowEnd: t(-1),
      },
      // should be left: open window
      {
        id: "keep_open",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        windowEnd: t(+30 * MIN),
      },
      // should be left: claimed
      {
        id: "keep_claimed",
        status: "PENDING",
        claimedAt: t(-15 * MIN),
        completedAt: null,
        windowEnd: t(-10 * MIN),
      },
      // should be left: done
      {
        id: "keep_done",
        status: "DONE",
        claimedAt: t(-15 * MIN),
        completedAt: t(-12 * MIN),
        windowEnd: t(-10 * MIN),
      },
      // should be left: already missed
      {
        id: "keep_missed",
        status: "MISSED",
        claimedAt: null,
        completedAt: null,
        windowEnd: t(-40 * MIN),
      },
    ];
  });

  it("marks EXACTLY the two eligible rows and nothing else", async () => {
    const res = await markMissedWarmupTasks(NOW);

    expect(res).toEqual({ missed: 2 });
    expect(statusOf("miss_a")).toBe("MISSED");
    expect(statusOf("miss_b")).toBe("MISSED");
    // everything else unchanged
    expect(statusOf("keep_open")).toBe("PENDING");
    expect(statusOf("keep_claimed")).toBe("PENDING");
    expect(statusOf("keep_done")).toBe("DONE");
    expect(statusOf("keep_missed")).toBe("MISSED");
  });

  it("is IDEMPOTENT — a second immediate sweep marks 0 more (the missed set is now stable)", async () => {
    const first = await markMissedWarmupTasks(NOW);
    expect(first).toEqual({ missed: 2 });

    const second = await markMissedWarmupTasks(NOW);
    expect(second).toEqual({ missed: 0 });

    // Counts of each status are stable across the second run.
    const missed = state.rows.filter((r) => r.status === "MISSED").length;
    expect(missed).toBe(3); // miss_a, miss_b, keep_missed
  });

  it("performs the write as a SINGLE atomic updateMany (no read-then-write race window)", async () => {
    await markMissedWarmupTasks(NOW);
    expect(mockPrisma.vaWarmupTask.updateMany).toHaveBeenCalledTimes(1);
    const call = mockPrisma.vaWarmupTask.updateMany.mock.calls[0][0];
    expect(call.data).toEqual({ status: "MISSED" });
    expect(call.where).toMatchObject({ status: "PENDING", claimedAt: null });
    expect(call.where.windowEnd).toHaveProperty("lt");
    // The relation filter that excludes non-publishing posts is present.
    expect(call.where.scheduledPost).toEqual({
      status: { notIn: ["CANCELLED", "REJECTED", "FAILED"] },
    });
  });
});

describe("markMissedWarmupTasks — excludes tasks whose post will never publish", () => {
  const closedPending = (id: string, status: PostStatus): Row => ({
    id,
    status: "PENDING",
    claimedAt: null,
    completedAt: null,
    windowEnd: t(-5 * MIN), // window closed 5 min ago
    scheduledPost: { status },
  });

  it("does NOT mark a closed/unclaimed task whose post is CANCELLED (no false MISSED)", async () => {
    state.rows = [closedPending("cancelled", "CANCELLED")];
    const res = await markMissedWarmupTasks(NOW);
    // The post was cancelled — its warmup window closing is not a silent miss.
    expect(res).toEqual({ missed: 0 });
    expect(statusOf("cancelled")).toBe("PENDING");
  });

  it("does NOT mark a task whose post is REJECTED", async () => {
    state.rows = [closedPending("rejected", "REJECTED")];
    const res = await markMissedWarmupTasks(NOW);
    expect(res).toEqual({ missed: 0 });
    expect(statusOf("rejected")).toBe("PENDING");
  });

  it("does NOT mark a task whose post is FAILED", async () => {
    state.rows = [closedPending("failed", "FAILED")];
    const res = await markMissedWarmupTasks(NOW);
    expect(res).toEqual({ missed: 0 });
    expect(statusOf("failed")).toBe("PENDING");
  });

  it("DOES mark a task whose post is still SCHEDULED (a genuine silent miss)", async () => {
    state.rows = [closedPending("scheduled", "SCHEDULED")];
    const res = await markMissedWarmupTasks(NOW);
    expect(res).toEqual({ missed: 1 });
    expect(statusOf("scheduled")).toBe("MISSED");
  });

  it("DOES mark tasks for PUBLISHING / PUBLISHED / PARTIALLY_PUBLISHED / PENDING_APPROVAL posts", async () => {
    state.rows = [
      closedPending("publishing", "PUBLISHING"),
      closedPending("published", "PUBLISHED"),
      closedPending("partial", "PARTIALLY_PUBLISHED"),
      closedPending("pending_approval", "PENDING_APPROVAL"),
    ];
    const res = await markMissedWarmupTasks(NOW);
    expect(res).toEqual({ missed: 4 });
    expect(statusOf("publishing")).toBe("MISSED");
    expect(statusOf("published")).toBe("MISSED");
    expect(statusOf("partial")).toBe("MISSED");
    expect(statusOf("pending_approval")).toBe("MISSED");
  });

  it("in a mixed table marks EXACTLY the publishable-post rows and skips the dead-post ones", async () => {
    state.rows = [
      closedPending("live_a", "SCHEDULED"),
      closedPending("dead_cancel", "CANCELLED"),
      closedPending("live_b", "PUBLISHED"),
      closedPending("dead_reject", "REJECTED"),
      closedPending("dead_fail", "FAILED"),
    ];
    const res = await markMissedWarmupTasks(NOW);
    expect(res).toEqual({ missed: 2 });
    expect(statusOf("live_a")).toBe("MISSED");
    expect(statusOf("live_b")).toBe("MISSED");
    expect(statusOf("dead_cancel")).toBe("PENDING");
    expect(statusOf("dead_reject")).toBe("PENDING");
    expect(statusOf("dead_fail")).toBe("PENDING");
  });
});

describe("markMissedWarmupTasks — misc edges", () => {
  it("returns { missed: 0 } on an empty table", async () => {
    state.rows = [];
    const res = await markMissedWarmupTasks(NOW);
    expect(res).toEqual({ missed: 0 });
  });

  it("defaults `now` to the current instant when omitted (a long-closed window still gets swept)", async () => {
    state.rows = [
      {
        id: "ancient",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        windowEnd: new Date("2000-01-01T00:00:00.000Z"),
      },
      {
        id: "future",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        windowEnd: new Date("2999-01-01T00:00:00.000Z"),
      },
    ];

    const res = await markMissedWarmupTasks(); // no arg → new Date()

    expect(res).toEqual({ missed: 1 });
    expect(statusOf("ancient")).toBe("MISSED");
    expect(statusOf("future")).toBe("PENDING");
  });
});
