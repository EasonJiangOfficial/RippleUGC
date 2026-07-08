/**
 * Inc-6 VA runsheet — CLAIM / COMPLETE atomicity + IDOR (adversarial).
 *
 * Exercises lib/va/warmup-task-actions.ts against a FAITHFUL in-memory
 * prisma.vaWarmupTask mock that enforces the SAME double-scope + atomic-guard
 * semantics the DB would:
 *
 *   - findFirst/updateMany WHERE is matched field-by-field:
 *       id, vaUserId, scheduledPost.userId ∈ creatorIds, and (when present)
 *       status === where.status, claimedAt === null.
 *   - updateMany returns { count } and MUTATES the store row only for rows the
 *     WHERE actually matched — so the status/claimedAt precondition living
 *     INSIDE the write is what makes a double-click / race a 0-row no-op.
 *
 * The mock never short-circuits the guard: if the code dropped `status` or
 * `claimedAt` from the updateMany WHERE, the "second claim/complete" and
 * "race" tests below would see a double-effect and FAIL. If it dropped
 * `vaUserId` or the `scheduledPost.userId ∈ creatorIds` scope, the IDOR tests
 * would see a cross-VA write and FAIL.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  id: string;
  vaUserId: string;
  postUserId: string; // scheduledPost.userId (the creator)
  status: "PENDING" | "DONE" | "MISSED";
  claimedAt: Date | null;
  completedAt: Date | null;
}

const state = vi.hoisted(() => ({ rows: [] as Row[] }));

type Where = Record<string, unknown>;

/** creatorIds scope: scheduledPost.userId ∈ { in: [...] }. */
function inScope(row: Row, where: Where): boolean {
  const sp = where.scheduledPost as
    | { userId?: { in?: string[] } }
    | undefined;
  const ids = sp?.userId?.in;
  if (ids === undefined) return true; // no scope constraint in this WHERE
  return ids.includes(row.postUserId);
}

/** Full WHERE matcher used by BOTH findFirst and updateMany. */
function whereMatches(row: Row, where: Where): boolean {
  if (where.id !== undefined && where.id !== row.id) return false;
  if (where.vaUserId !== undefined && where.vaUserId !== row.vaUserId)
    return false;
  if (!inScope(row, where)) return false;
  // Atomic-guard preconditions (only present on updateMany writes):
  if ("status" in where && row.status !== where.status) return false;
  if ("claimedAt" in where) {
    // code only ever passes `claimedAt: null`
    if (where.claimedAt === null && row.claimedAt !== null) return false;
  }
  return true;
}

const mockPrisma = vi.hoisted(() => ({
  vaWarmupTask: {
    findFirst: vi.fn(async ({ where }: { where: Where }) => {
      const r = state.rows.find((x) => whereMatches(x, where));
      return r
        ? { id: r.id, status: r.status, claimedAt: r.claimedAt }
        : null;
    }),
    updateMany: vi.fn(
      async ({ where, data }: { where: Where; data: Record<string, unknown> }) => {
        let count = 0;
        for (const r of state.rows) {
          if (!whereMatches(r, where)) continue;
          if ("status" in data) r.status = data.status as Row["status"];
          if ("claimedAt" in data) r.claimedAt = data.claimedAt as Date;
          if ("completedAt" in data) r.completedAt = data.completedAt as Date;
          count += 1;
        }
        return { count };
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  claimVaWarmupTask,
  completeVaWarmupTask,
} from "@/lib/va/warmup-task-actions";

// vaA is assigned creators creatorA1 + creatorA2. vaB is assigned creatorB.
const VA_A = "va_A";
const VA_B = "va_B";
const CREATOR_A1 = "creator_A1";
const CREATOR_A2 = "creator_A2";
const CREATOR_B = "creator_B";
const SCOPE_A = [CREATOR_A1, CREATOR_A2];

beforeEach(() => {
  state.rows = [
    // vaA's own PENDING task for an assigned creator.
    { id: "t_own", vaUserId: VA_A, postUserId: CREATOR_A1, status: "PENDING", claimedAt: null, completedAt: null },
    // vaA's task already MISSED (sweep closed the window).
    { id: "t_missed", vaUserId: VA_A, postUserId: CREATOR_A1, status: "MISSED", claimedAt: null, completedAt: null },
    // vaA's task already DONE.
    { id: "t_done", vaUserId: VA_A, postUserId: CREATOR_A2, status: "DONE", claimedAt: new Date("2026-07-07T10:00:00Z"), completedAt: new Date("2026-07-07T10:05:00Z") },
    // A task stamped to vaB (different VA) — but its creator IS in vaA's scope.
    // Cross-VA IDOR: vaA must NOT be able to touch it (vaUserId mismatch).
    { id: "t_otherVa", vaUserId: VA_B, postUserId: CREATOR_A1, status: "PENDING", claimedAt: null, completedAt: null },
    // vaA-stamped task whose creator is NOT in vaA's scope (unassigned creator).
    // Realistic drift: task carries vaUserId=vaA but the creator was reassigned.
    { id: "t_unassigned", vaUserId: VA_A, postUserId: CREATOR_B, status: "PENDING", claimedAt: null, completedAt: null },
  ];
  vi.clearAllMocks();
});

function row(id: string): Row {
  const r = state.rows.find((x) => x.id === id);
  if (!r) throw new Error(`no row ${id}`);
  return r;
}

describe("claimVaWarmupTask — happy path stamps claimedAt, status stays PENDING", () => {
  it("PENDING & unclaimed → ok, claimedAt set, status UNCHANGED (sweep-safe marker)", async () => {
    const before = Date.now();
    const res = await claimVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(res).toEqual({ ok: true });

    const r = row("t_own");
    expect(r.status).toBe("PENDING"); // claim must NOT flip status
    expect(r.claimedAt).toBeInstanceOf(Date);
    expect(r.claimedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(r.completedAt).toBeNull();
  });

  it("the atomic guard lives INSIDE updateMany (status:PENDING + claimedAt:null in WHERE)", async () => {
    await claimVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(mockPrisma.vaWarmupTask.updateMany).toHaveBeenCalledTimes(1);
    const where = mockPrisma.vaWarmupTask.updateMany.mock.calls[0][0].where as Where;
    expect(where).toMatchObject({ id: "t_own", vaUserId: VA_A, status: "PENDING", claimedAt: null });
    expect((where.scheduledPost as { userId: { in: string[] } }).userId.in).toEqual(SCOPE_A);
    // MONEY-FREE: the write only ever touches claimedAt.
    const data = mockPrisma.vaWarmupTask.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(Object.keys(data)).toEqual(["claimedAt"]);
  });
});

describe("claimVaWarmupTask — double-claim / race is a 0-row no-op (NOT a double-effect)", () => {
  it("second sequential claim → 409, claimedAt NOT re-stamped", async () => {
    const first = await claimVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(first.ok).toBe(true);
    const firstClaimedAt = row("t_own").claimedAt!.getTime();

    const second = await claimVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(second).toEqual({ ok: false, status: 409, message: expect.any(String) });
    // Same instant — the second call must not overwrite the first claim.
    expect(row("t_own").claimedAt!.getTime()).toBe(firstClaimedAt);
  });

  it("RACE: precheck reads a STALE unclaimed snapshot, but updateMany still 0-rows → 409", async () => {
    // Simulate two tabs: findFirst returns the pre-claim snapshot (PENDING,
    // claimedAt null) even though another writer already claimed the row. The
    // ONLY thing that can stop a double-claim is the guard inside updateMany.
    const staleClaim = new Date("2026-07-07T09:00:00Z");
    row("t_own").claimedAt = staleClaim; // another writer already claimed
    row("t_own").status = "PENDING";
    mockPrisma.vaWarmupTask.findFirst.mockResolvedValueOnce({
      id: "t_own",
      status: "PENDING",
      claimedAt: null, // STALE: reader thinks it's unclaimed
    });

    const res = await claimVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(res).toEqual({ ok: false, status: 409, message: expect.any(String) });
    // The real row's claim instant is untouched → no lost update / double claim.
    expect(row("t_own").claimedAt!.getTime()).toBe(staleClaim.getTime());
  });
});

describe("claimVaWarmupTask — non-PENDING states are 409 (unchanged)", () => {
  it("claiming a MISSED task → 409, still MISSED, no write", async () => {
    const res = await claimVaWarmupTask("t_missed", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(row("t_missed").status).toBe("MISSED");
    expect(row("t_missed").claimedAt).toBeNull();
    expect(mockPrisma.vaWarmupTask.updateMany).not.toHaveBeenCalled();
  });

  it("claiming a DONE task → 409, still DONE", async () => {
    const res = await claimVaWarmupTask("t_done", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(row("t_done").status).toBe("DONE");
  });
});

describe("claimVaWarmupTask — IDOR: cross-VA / unassigned creator → 404, no write", () => {
  it("task stamped to ANOTHER VA (creator in scope but vaUserId mismatch) → 404, untouched", async () => {
    const res = await claimVaWarmupTask("t_otherVa", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(row("t_otherVa").status).toBe("PENDING");
    expect(row("t_otherVa").claimedAt).toBeNull();
    expect(mockPrisma.vaWarmupTask.updateMany).not.toHaveBeenCalled();
  });

  it("task for an UNASSIGNED creator (postUserId ∉ creatorIds) → 404, untouched", async () => {
    const res = await claimVaWarmupTask("t_unassigned", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(row("t_unassigned").claimedAt).toBeNull();
    expect(mockPrisma.vaWarmupTask.updateMany).not.toHaveBeenCalled();
  });

  it("vaB tries to claim vaA's own task → 404, untouched (both scope AND vaUserId wrong)", async () => {
    const res = await claimVaWarmupTask("t_own", VA_B, [CREATOR_B]);
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(row("t_own").claimedAt).toBeNull();
  });

  it("empty creatorIds scope → 404 (no assignments), no query on updateMany", async () => {
    const res = await claimVaWarmupTask("t_own", VA_A, []);
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(row("t_own").claimedAt).toBeNull();
    expect(mockPrisma.vaWarmupTask.updateMany).not.toHaveBeenCalled();
  });

  it("nonexistent task id → 404", async () => {
    const res = await claimVaWarmupTask("t_nope", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 404 });
  });
});

describe("completeVaWarmupTask — PENDING → DONE stamps completedAt", () => {
  it("completes an UNCLAIMED PENDING task directly (one-click done)", async () => {
    const before = Date.now();
    const res = await completeVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(res).toEqual({ ok: true });

    const r = row("t_own");
    expect(r.status).toBe("DONE");
    expect(r.completedAt).toBeInstanceOf(Date);
    expect(r.completedAt!.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("completes AFTER a claim, preserving claimedAt", async () => {
    await claimVaWarmupTask("t_own", VA_A, SCOPE_A);
    const claimedAt = row("t_own").claimedAt!.getTime();

    const res = await completeVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(res).toEqual({ ok: true });
    expect(row("t_own").status).toBe("DONE");
    expect(row("t_own").claimedAt!.getTime()).toBe(claimedAt); // untouched
    expect(row("t_own").completedAt).toBeInstanceOf(Date);
  });

  it("updateMany WHERE carries the PENDING guard + full scope; data is money-free", async () => {
    await completeVaWarmupTask("t_own", VA_A, SCOPE_A);
    const call = mockPrisma.vaWarmupTask.updateMany.mock.calls[0][0];
    expect(call.where).toMatchObject({ id: "t_own", vaUserId: VA_A, status: "PENDING" });
    expect((call.where.scheduledPost as { userId: { in: string[] } }).userId.in).toEqual(SCOPE_A);
    expect(Object.keys(call.data).sort()).toEqual(["completedAt", "status"]);
    expect(call.data.status).toBe("DONE");
  });
});

describe("completeVaWarmupTask — double-complete / already-terminal is a 409 no-op", () => {
  it("second complete → 409, completedAt NOT re-stamped", async () => {
    const first = await completeVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(first.ok).toBe(true);
    const firstCompleted = row("t_own").completedAt!.getTime();

    const second = await completeVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(second).toMatchObject({ ok: false, status: 409 });
    expect(row("t_own").status).toBe("DONE");
    expect(row("t_own").completedAt!.getTime()).toBe(firstCompleted);
  });

  it("completing an already-DONE task → 409, unchanged", async () => {
    const completedBefore = row("t_done").completedAt!.getTime();
    const res = await completeVaWarmupTask("t_done", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(row("t_done").completedAt!.getTime()).toBe(completedBefore);
  });

  it("completing a MISSED task → 409 (a closed window can't be back-filled)", async () => {
    const res = await completeVaWarmupTask("t_missed", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(row("t_missed").status).toBe("MISSED");
    expect(row("t_missed").completedAt).toBeNull();
  });

  it("RACE: stale PENDING snapshot but row already DONE → updateMany 0-rows → 409", async () => {
    row("t_own").status = "DONE";
    row("t_own").completedAt = new Date("2026-07-07T08:00:00Z");
    mockPrisma.vaWarmupTask.findFirst.mockResolvedValueOnce({
      id: "t_own",
      status: "PENDING", // stale reader view
      claimedAt: null,
    });
    const res = await completeVaWarmupTask("t_own", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(row("t_own").completedAt!.getTime()).toBe(new Date("2026-07-07T08:00:00Z").getTime());
  });
});

describe("completeVaWarmupTask — IDOR: cross-VA / unassigned → 404, no write", () => {
  it("task stamped to another VA → 404, untouched, no updateMany", async () => {
    const res = await completeVaWarmupTask("t_otherVa", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(row("t_otherVa").status).toBe("PENDING");
    expect(row("t_otherVa").completedAt).toBeNull();
    expect(mockPrisma.vaWarmupTask.updateMany).not.toHaveBeenCalled();
  });

  it("task for an unassigned creator → 404, untouched", async () => {
    const res = await completeVaWarmupTask("t_unassigned", VA_A, SCOPE_A);
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(row("t_unassigned").status).toBe("PENDING");
    expect(row("t_unassigned").completedAt).toBeNull();
  });

  it("empty creatorIds → 404, no write", async () => {
    const res = await completeVaWarmupTask("t_own", VA_A, []);
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(row("t_own").status).toBe("PENDING");
    expect(mockPrisma.vaWarmupTask.updateMany).not.toHaveBeenCalled();
  });
});
