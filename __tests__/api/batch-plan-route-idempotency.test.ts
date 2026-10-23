/**
 * POST /api/posts/batch-plan — A REPLAYED ITEM MUST NOT MINT A SECOND ROW,
 * AND MUST NOT CHARGE THE 4 EDIT CREDITS TWICE.
 *
 * ═══ THE DEFECT (Codex gpt-5.6-sol, 2026-08, HIGH, confirmed) ══════════════
 *   "If the batch-plan route commits but its response is lost, aborted, or
 *    lacks outcomes, every item becomes retryable ROW_FAILED. Replaying the
 *    same payload creates new planner rows. Items carrying autoEdit: true also
 *    create new charged edit requests."
 *
 * The `ref` was checked for duplicates only WITHIN one request
 * (`new Set(items.map(i => i.ref))`) and was never persisted, so it could not
 * see a replay at all.
 *
 * ⚠️ WHY `assignBatchEditRequest` CALL COUNT IS THE CREDIT ASSERTION. It is the
 * only path from this route to `createEditRequest`, which its own docblock
 * names "the only authority" for the 4-credit `EDIT` debit — the debit is
 * posted inside the transaction that creates the `EditRequest`, so it cannot
 * happen without this call and cannot happen twice for one call. Counting the
 * call is therefore counting the charge, without this test having to stand up
 * the credit engine and re-assert what `lib/editor/__tests__` already pins.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({
  rows: [] as any[],
  seq: 0,
  /** Set to a promise to SUSPEND every `scheduledPost.create` on it. The only
   *  way to get a real interleaving of two in-flight requests in this harness. */
  gate: null as Promise<void> | null,
}));
const kv = vi.hoisted(() => new Map<string, string>());
/**
 * The DURABLE half — a `batchOperation` delegate with a real unique constraint.
 * The Redis lease catches two CONCURRENT submits; this table catches a
 * SEQUENTIAL retry at any distance in time, including after the 15-minute lease
 * has expired. Both are exercised here.
 */
const batchOps = vi.hoisted(
  () => ({ current: null as unknown as FakeBatchOperationDelegate }),
);
const rateLimited = vi.hoisted(() => ({ current: false }));
const assignMock = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true as const, editRequestId: "er-1" })),
);

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () =>
    rateLimited.current
      ? { allowed: false, remaining: 0, retryAfterSec: 60 }
      : { allowed: true, remaining: 19, retryAfterSec: 0 },
  // An in-memory Redis that honours the ONE flag the atomic claim depends on.
  // `SET … NX` must return null when the key already exists — a mock that always
  // answered "OK" would make an NX claim look like it worked while two callers
  // both held it, which is the exact defect being fixed here.
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
    eval: async (_script: string, _numKeys: number, k: string, expected: string) => {
      if (kv.get(k) !== expected) return 0;
      kv.delete(k);
      return 1;
    },
  }),
}));
vi.mock("@/lib/plan", () => ({
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: () => "PRO",
  remainingPostsToday: async () => ({ limit: 100, usedToday: 0, remaining: 100 }),
  remainingTrialPosts: async () => ({ limit: Infinity, used: 0, remaining: Infinity }),
  // A PRO creator, not a trialing one — the trial's 5-post budget is not this
  // file's subject. It is pinned over the REAL `canCreatePost` in
  // `__tests__/u05-batch-plan-trial-cap.test.ts`.
  canCreatePost: async () => ({ allowed: true }),
}));
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: async () => ({ allowed: true }),
}));
vi.mock("@/lib/editor/creator-requests", () => ({
  resolveCreatorEditRequestGate: async () => ({}),
}));
vi.mock("@/lib/editor/batch-edit-assign", () => ({
  assignBatchEditRequest: (...a: unknown[]) => assignMock(...(a as [])),
}));
// The whole-batch editor quote is re-proven by the real route; this lane is
// about the replay, so the offer is stubbed OPEN and only that one export is
// replaced — every other rule in the module stays real.
vi.mock("@/lib/planner/batch-plan", async () => {
  const actual = await vi.importActual<typeof import("@/lib/planner/batch-plan")>(
    "@/lib/planner/batch-plan",
  );
  return {
    ...actual,
    evaluateBatchEditAssign: () => ({ offered: true, blocked: null }),
  };
});
// `createScheduledPostRow` is the shared scheduling chokepoint; it runs the
// credit hook and then the caller's thunk. BATCH_PLAN is a free origin, so the
// hook is a no-op here and passing the thunk through is faithful.
vi.mock("@/lib/scheduling/create", () => ({
  createScheduledPostRow: async (_intent: unknown, thunk: () => Promise<unknown>) =>
    thunk(),
}));

vi.mock("@/lib/prisma", async () => {
  const { createFakeBatchOperationDelegate } = await import(
    "@/lib/idempotency/__tests__/fake-batch-operation"
  );
  batchOps.current = createFakeBatchOperationDelegate();
  const prismaStub: Record<string, unknown> = {
    campaign: { findFirst: vi.fn(async () => null) },
    // `count` backs the accounts-gate
    // (lib/posts/require-linked-account-campaign.ts) — satisfied by default
    // so this suite (batch-plan idempotency) is unaffected.
    connectedAccount: { count: vi.fn(async () => 1) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO", brandId: null })) },
    video: {
      findMany: vi.fn(async ({ where }: any) =>
        where.id.in.map((id: string) => ({ id })),
      ),
    },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        if (store.gate) await store.gate;
        const row = { id: `row-${++store.seq}`, ...data };
        store.rows.push(row);
        return row;
      }),
    },
    batchOperation: batchOps.current,
  };
  // ⚠️ THIS FAKE TRANSACTION ROLLS BACK, AND IT HAS TO. The durable identity is
  // written in the SAME per-item transaction as the planner row, so the P2002
  // that refuses a duplicate must take the insert down with it. A fake that
  // committed the row anyway would show two rows where Postgres produces one.
  prismaStub.$transaction = async (fn: (tx: unknown) => unknown) => {
    const mark = store.rows.length;
    try {
      return await fn(prismaStub);
    } catch (err) {
      store.rows.length = mark;
      throw err;
    }
  };
  return { prisma: prismaStub };
});

const route = await import("@/app/api/posts/batch-plan/route");

function planReq(body: Record<string, unknown>) {
  return new NextRequest("https://t/api/posts/batch-plan", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** One plain item, and one marked for the editors. */
function payload(over: Record<string, unknown> = {}) {
  return {
    batchRunId: "run-1",
    referenceVideoId: "https://insta/reel/abc",
    items: [
      {
        ref: "r1",
        videoId: "vid-1",
        description: "one",
        scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
        autoEdit: true,
      },
    ],
    ...over,
  };
}

beforeEach(() => {
  store.rows.length = 0;
  store.seq = 0;
  store.gate = null;
  kv.clear();
  batchOps.current.clear();
  rateLimited.current = false;
  assignMock.mockClear();
  assignMock.mockResolvedValue({ ok: true as const, editRequestId: "er-1" });
});

// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ a replayed batch-plan item mints ONE row and charges the edit ONCE", () => {
  it("the second identical request creates nothing and returns the ORIGINAL ids", async () => {
    const first = await route.POST(planReq(payload()));
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.outcomes[0]).toMatchObject({
      ref: "r1",
      status: "planned",
      postId: "row-1",
      editRequestId: "er-1",
    });
    expect(store.rows).toHaveLength(1);

    // The retry after a lost response.
    const second = await route.POST(planReq(payload()));
    const secondBody = await second.json();

    // Same row, same edit request — reported as PLANNED, because it is.
    expect(secondBody.outcomes[0]).toMatchObject({
      ref: "r1",
      status: "planned",
      postId: "row-1",
      editRequestId: "er-1",
    });
    // ⛳ NO SECOND ROW…
    expect(store.rows).toHaveLength(1);
    // ⛳ …AND NO SECOND 4-CREDIT EDIT DEBIT.
    expect(assignMock).toHaveBeenCalledTimes(1);
  });

  it("a row whose EDIT assignment failed is still claimed — the row exists", async () => {
    // The planner row is committed even when the handoff is refused, so a
    // replay must return it rather than mint a duplicate. The edit is retried
    // from the planner row's own "Send this to an editor", not by re-running
    // the batch item.
    assignMock.mockResolvedValue({
      ok: false as const,
      message: "Couldn't hand this clip to the editors.",
    } as never);

    await route.POST(planReq(payload()));
    expect(store.rows).toHaveLength(1);

    const second = await route.POST(planReq(payload()));
    const body = await second.json();

    expect(body.outcomes[0]).toMatchObject({ status: "planned", postId: "row-1" });
    expect(body.outcomes[0].editRequestId).toBeUndefined();
    expect(store.rows).toHaveLength(1);
    // Not called a second time — the row it would attach to already exists.
    expect(assignMock).toHaveBeenCalledTimes(1);
  });

  it("a DIFFERENT ref in the same run is a genuinely different item", async () => {
    await route.POST(planReq(payload()));
    await route.POST(
      planReq(
        payload({
          items: [
            {
              ref: "r2",
              videoId: "vid-1",
              description: "two",
              scheduledAt: new Date(Date.now() + 7_200_000).toISOString(),
            },
          ],
        }),
      ),
    );

    expect(store.rows).toHaveLength(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ THE TWO WINDOWS CODEX FOUND (2026-08, HIGH, both reproduced before fixing)
// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ a row that COMMITTED is never reported as 'nothing was created'", () => {
  it("an editor handoff that THROWS must not turn a committed row into retryable ROW_FAILED", async () => {
    // `assignBatchEditRequest`'s docblock claims "NEVER THROWS", but its storage
    // verification and its Prisma transaction are unguarded — so it can. The
    // route's per-item catch then reports `ROW_FAILED`, whose own docblock says
    // it "ASSERTS no row exists", and never claims the operation. The creator
    // presses Retry and buys a second planner row and a second 4-credit EDIT.
    assignMock.mockRejectedValueOnce(new Error("verifyIngredientObjects exploded"));

    const first = await route.POST(planReq(payload()));
    const firstBody = await first.json();

    // The row IS committed — the insert happened before the handoff.
    expect(store.rows).toHaveLength(1);
    // …so the item must be reported against that row, not as a fresh failure.
    expect(firstBody.outcomes[0]).toMatchObject({ status: "planned", postId: "row-1" });
    expect(firstBody.outcomes[0].editFailure).toEqual(expect.any(String));

    // And the retry must find the claim rather than mint a duplicate.
    const second = await route.POST(planReq(payload()));
    expect((await second.json()).outcomes[0]).toMatchObject({
      status: "planned",
      postId: "row-1",
    });
    expect(store.rows).toHaveLength(1);
    // ⛳ THE MONEY: one 4-credit EDIT debit, not two.
    expect(assignMock).toHaveBeenCalledTimes(1);
  });
});

describe("⛳ two CONCURRENT submits of the same item are one operation", () => {
  it("both requests race past the replay read; only one may create and charge", async () => {
    // A real interleaving, not an argument about one: `scheduledPost.create` is
    // suspended on a latch, so request B genuinely runs its replay check while
    // request A is mid-flight and has claimed nothing yet.
    let release!: () => void;
    store.gate = new Promise<void>((r) => (release = r));

    const a = route.POST(planReq(payload()));
    // Let A run until it suspends inside `create` (or, once fixed, until it has
    // taken the claim), then start B and let it run to ITS decision point.
    await new Promise((r) => setTimeout(r, 10));
    const b = route.POST(planReq(payload()));
    await new Promise((r) => setTimeout(r, 10));
    release();
    const [ra, rb] = await Promise.all([a, b]);

    const outcomes = [
      ...(await ra.json()).outcomes,
      ...(await rb.json()).outcomes,
    ];
    // Exactly one row, exactly one edit charge, across BOTH requests.
    expect(store.rows).toHaveLength(1);
    expect(assignMock).toHaveBeenCalledTimes(1);
    // And the loser is never told a row was created that it did not create.
    const planned = outcomes.filter((o: any) => o.status === "planned");
    expect(planned.every((o: any) => o.postId === "row-1")).toBe(true);
  });
});

describe("pre-commit refusals still retry freely", () => {
  it("⛳ a 429 claims nothing and the retry succeeds", async () => {
    rateLimited.current = true;
    const refused = await route.POST(planReq(payload()));
    expect(refused.status).toBe(429);
    expect(store.rows).toHaveLength(0);
    expect(kv.size).toBe(0);

    rateLimited.current = false;
    const retried = await route.POST(planReq(payload()));

    expect(retried.status).toBe(200);
    expect(store.rows).toHaveLength(1);
    expect(assignMock).toHaveBeenCalledTimes(1);
  });

  it("⛳ a DAY CAP denial claims nothing — tomorrow's retry must still plan the row", async () => {
    // The cap is not a commit. Claiming here would permanently swallow the item.
    const plan = await import("@/lib/plan");
    vi.spyOn(plan, "remainingPostsToday").mockResolvedValueOnce({
      limit: 100,
      usedToday: 100,
      remaining: 0,
    } as never);

    const capped = await route.POST(planReq(payload()));
    const body = await capped.json();
    expect(body.outcomes[0].code).toBe("DAY_CAP_REACHED");
    expect(store.rows).toHaveLength(0);
    expect(kv.size).toBe(0);

    const tomorrow = await route.POST(planReq(payload()));
    expect((await tomorrow.json()).outcomes[0].status).toBe("planned");
    expect(store.rows).toHaveLength(1);
  });
});

/**
 * ═══ THE WINDOW REDIS COULD NOT CLOSE (owner-approved, 2026-08-11) ════════
 *
 * The Redis claim is a LEASE, not a record: a process that dies between the
 * commit and the lease upgrade leaves a sentinel that EXPIRES in 15 minutes.
 * Every test above lives inside that window. These wipe the store entirely,
 * which is strictly worse than an expiry, and are what the
 * `@@unique([userId, flow, batchRunId, ref])` table exists for.
 *
 * The stakes are higher on THIS route than on /api/posts: a duplicated
 * batch-plan item is a duplicated 4-credit EDIT.
 */
describe("⛳ the DURABLE identity survives the lease", () => {
  it("a retry AFTER the lease is gone mints no second row and no second edit", async () => {
    const first = await route.POST(planReq(payload()));
    expect((await first.json()).outcomes[0].postId).toBe("row-1");
    expect(store.rows).toHaveLength(1);
    expect(assignMock).toHaveBeenCalledTimes(1);

    // The process died, or 15 minutes passed, or Redis was flushed.
    kv.clear();

    const retry = await route.POST(planReq(payload()));
    const body = await retry.json();

    expect(body.outcomes[0]).toMatchObject({
      ref: "r1",
      status: "planned",
      postId: "row-1",
      editRequestId: "er-1",
    });
    // ⛳ NO SECOND ROW…
    expect(store.rows).toHaveLength(1);
    // ⛳ …AND NO SECOND 4-CREDIT EDIT DEBIT, with the lease long gone.
    expect(assignMock).toHaveBeenCalledTimes(1);
  });

  it("the CONSTRAINT is load-bearing: a lost DB read still cannot mint a second row", async () => {
    await route.POST(planReq(payload()));
    kv.clear();

    // Force the pre-flight replay read to miss so the item runs all the way to
    // the insert. Only the unique index can stop it now.
    const spy = vi
      .spyOn(batchOps.current, "findUnique")
      .mockImplementationOnce(async () => null);

    const retry = await route.POST(planReq(payload()));
    spy.mockRestore();
    const body = await retry.json();

    expect(body.outcomes[0]).toMatchObject({ ref: "r1", status: "planned", postId: "row-1" });
    expect(store.rows).toHaveLength(1);
    expect(assignMock).toHaveBeenCalledTimes(1);
  });

  it("records the durable row under the batch-plan flow, with the item's ref", async () => {
    await route.POST(planReq(payload()));

    const row = batchOps.current.rows.find((r) => r.ref === "r1");
    expect(row).toBeTruthy();
    expect(row!.flow).toBe("batch-plan");
    expect(row!.postId).toBe("row-1");
    // The edit request is attached AFTER the row commits (the handoff is a
    // separate call), so a durable replay still names it.
    expect(row!.editRequestId).toBe("er-1");
  });
});

describe("the flow's namespace is its own", () => {
  it("⛳ a batch-POST claim on the same (run, ref) does not answer here", async () => {
    // Two different things are being created — a scheduled post and a
    // targetless planner row. Answering one with the other would silently
    // swallow whichever the creator asked for second.
    const { batchOperationKey, claimBatchOperation } = await import(
      "@/lib/idempotency/batch-operations"
    );
    await claimBatchOperation(
      batchOperationKey("batch-post", "creator-1", "run-1", "r1"),
      { postId: "a-scheduled-post" },
    );

    const res = await route.POST(planReq(payload()));
    const body = await res.json();

    expect(body.outcomes[0].postId).toBe("row-1");
    expect(store.rows).toHaveLength(1);
  });
});
