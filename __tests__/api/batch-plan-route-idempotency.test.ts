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

const store = vi.hoisted(() => ({ rows: [] as any[], seq: 0 }));
const kv = vi.hoisted(() => new Map<string, string>());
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
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string) => {
      kv.set(k, v);
      return "OK";
    },
  }),
}));
vi.mock("@/lib/plan", () => ({
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: () => "PRO",
  remainingPostsToday: async () => ({ limit: 100, usedToday: 0, remaining: 100 }),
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

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO", brandId: null })) },
    video: {
      findMany: vi.fn(async ({ where }: any) =>
        where.id.in.map((id: string) => ({ id })),
      ),
    },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `row-${++store.seq}`, ...data };
        store.rows.push(row);
        return row;
      }),
    },
  },
}));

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
  kv.clear();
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
