/**
 * `POST /api/posts/batch-plan` — THE TRIAL'S 5-POST BUDGET APPLIES HERE TOO.
 *
 * The hole this file pins shut (U05): the route's ONLY quota read was
 * `remainingPostsToday`, which is `PLAN_LIMITS[effectivePlan].postsPerDay`
 * minus today's count and nothing else. A trialing creator resolves to MAX, so
 * that number is 100 — and the trial's "five videos and then choose a plan"
 * rule, which lives in `canCreatePost`, was never consulted on this path at
 * all.
 *
 * That is not a cosmetic gap, because the rows this route mints may ALREADY
 * CARRY THEIR `videoId`. The PATCH that later promotes such a row to
 * publishable gates on `if (videoId && !post.videoId)` — structurally skipped
 * by a row that arrived with its video attached. So fifty batch-planned rows
 * were fifty free posts on Ripple's posting partnership, per day, for the whole
 * trial window.
 *
 * ⚠️ `@/lib/plan` IS DELIBERATELY NOT MOCKED. The trial rule is the subject of
 * these tests; stubbing `canCreatePost` would assert the route calls a fake,
 * not that a used-up trial is actually refused. The REAL `canCreatePost`, the
 * REAL `needsTrialDecision`/`isTrialFunded` predicates and the REAL
 * `TRIAL_FREE_POSTS` constant all run here, over a fake Prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({
  rows: [] as any[],
  seq: 0,
  /** `ScheduledPost` rows with a PUBLISHED-class status — the trial's meter. */
  trialPostsPublished: 0,
  /**
   * Rows that are SCHEDULED / PENDING_APPROVAL / PUBLISHING — a slot SPOKEN FOR
   * but not yet spent. A DISJOINT set from `trialPostsPublished`: a row is in
   * exactly one of the two, so answering both counts with one number would
   * double-charge the budget and refuse a creator who still has slots.
   */
  trialPostsInFlight: 0,
  /** Today's created-with-a-video count — the DAY cap's meter. */
  postsCreatedToday: 0,
  /** The user row every `user.findUnique` answers with. */
  user: {} as Record<string, unknown>,
}));
const kv = vi.hoisted(() => new Map<string, string>());
const batchOps = vi.hoisted(
  () => ({ current: null as unknown as FakeBatchOperationDelegate }),
);

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 19, retryAfterSec: 0 }),
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
    eval: async (_s: string, _n: number, k: string, expected: string) => {
      if (kv.get(k) !== expected) return 0;
      kv.delete(k);
      return 1;
    },
  }),
}));
// `@/lib/plan` reaches for Stripe at module load; nothing under test calls it.
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: async () => ({ allowed: true }),
}));
vi.mock("@/lib/editor/creator-requests", () => ({
  resolveCreatorEditRequestGate: async () => ({
    planEligible: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: 4,
    accountStatus: "ACTIVE" as const,
    trialEditsRemaining: null,
  }),
}));
vi.mock("@/lib/editor/batch-edit-assign", () => ({
  assignBatchEditRequest: async () => ({ ok: true, editRequestId: "er-1" }),
}));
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
    // so this suite (trial post-budget) is unaffected.
    connectedAccount: { count: vi.fn(async () => 1) },
    user: { findUnique: vi.fn(async () => store.user) },
    video: {
      findMany: vi.fn(async ({ where }: any) =>
        where.id.in.map((id: string) => ({ id })),
      ),
    },
    scheduledPost: {
      // ⚠️ ONE DELEGATE, THREE DIFFERENT COUNTS — tell them apart by their
      // WHERE, never by call order. `countTrialPostsPublished` asks for the
      // PUBLISHED-class set; the budget's in-flight half asks for the
      // SCHEDULED/PENDING_APPROVAL/PUBLISHING set; `countPostsCreatedToday`
      // filters on `videoId` + `createdAt` and no status at all. Answering the
      // first two with one number double-counts the budget (a creator with 4
      // published reads as 8 and is refused with a slot to spare); answering
      // the third with a status number trips the DAY cap in a test about the
      // trial.
      count: vi.fn(async (args: any) => {
        const statuses: string[] | undefined = args?.where?.status?.in;
        if (!statuses) return store.postsCreatedToday;
        return statuses.includes("PUBLISHED")
          ? store.trialPostsPublished
          : store.trialPostsInFlight;
      }),
      // Production writes the row and its `BatchOperation` claim as ONE nested
      // create inside a single transaction, so the fake has to honour the
      // nested write too — otherwise a replay is never recorded and the
      // idempotency half of this suite asserts nothing.
      create: vi.fn(async ({ data }: any) => {
        const { batchOperations, ...rest } = data ?? {};
        const row = { id: `row-${++store.seq}`, ...rest };
        store.rows.push(row);
        if (batchOperations?.create) {
          await batchOps.current.create({
            data: { ...batchOperations.create, postId: row.id },
          });
        }
        return row;
      }),
    },
    batchOperation: batchOps.current,
  };
  // Production calls the ARRAY form (`$transaction([...promises])`) for the
  // batch insert and the callback form elsewhere; both roll the whole batch
  // back on a throw, which is the property this suite leans on.
  prismaStub.$transaction = async (arg: unknown) => {
    const mark = store.rows.length;
    try {
      return Array.isArray(arg)
        ? await Promise.all(arg)
        : await (arg as (tx: unknown) => unknown)(prismaStub);
    } catch (err) {
      store.rows.length = mark;
      throw err;
    }
  };
  return { prisma: prismaStub };
});

const route = await import("@/app/api/posts/batch-plan/route");

const soon = () => new Date(Date.now() + 3_600_000).toISOString();

/** A creator four days into the 7-day free trial, no card on file. */
const TRIALING_USER = {
  plan: "MAX",
  trialEndsAt: new Date(Date.now() + 3 * 24 * 3600_000),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
  brandId: null,
};

/**
 * The run id every request in this file claims under. Production makes
 * `batchRunId` REQUIRED (V2 let it default to a degraded `(userId, ref)`
 * identity); the trial budget is the subject here, so the envelope just has to
 * be a valid one, and the replay test seeds its `BatchOperation` rows under
 * this same id so they are found.
 */
const BATCH_RUN_ID = "run-u05";

function planReq(body: Record<string, unknown>) {
  return new NextRequest("https://t/api/posts/batch-plan", {
    method: "POST",
    body: JSON.stringify({ batchRunId: BATCH_RUN_ID, ...body }),
  });
}

/** 50 items, every one carrying an already-uploaded video. */
const fiftyVideoedItems = () =>
  Array.from({ length: 50 }, (_, i) => ({
    ref: `r${i}`,
    videoId: `vid-${i}`,
    scheduledAt: soon(),
  }));

beforeEach(() => {
  store.rows.length = 0;
  store.seq = 0;
  store.trialPostsPublished = 0;
  store.trialPostsInFlight = 0;
  store.postsCreatedToday = 0;
  store.user = { ...TRIALING_USER };
  kv.clear();
  batchOps.current.clear();
});

describe("POST /api/posts/batch-plan — the trial's 5-post budget", () => {
  it("refuses the WHOLE batch, creating nothing, once the trial's five are posted", async () => {
    store.trialPostsPublished = 5; // TRIAL_FREE_POSTS

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    // ⛳ THE ASSERTION THAT MATTERS, AND IT IS FIRST ON PURPOSE. A status code
    // alone would pass on a route that refused AFTER minting the rows — and a
    // committed row with a `videoId` is the whole exploit, because the PATCH
    // that promotes it to publishable skips its plan gate on a row that already
    // has its video.
    expect(store.rows).toHaveLength(0);

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/free trial/i);
    expect(body.upgradeRequired).toBe(true);
  });

  /**
   * ── RE-EXPRESSED FOR WHOLE-BATCH REFUSAL (owner ruling, 2026-08-26) ───────
   *
   * These three cases were written against PER-ITEM TRUNCATION: plan the slots
   * that fit, mark the rest REFUSED, answer 201. The owner chose whole-batch
   * refusal instead, so the shape they pinned no longer exists.
   *
   * The PROPERTY each one guards is unchanged and still asserted here: the
   * trial budget is a QUANTITY, not a yes/no, and the shortfall is measured
   * against the slots actually left. That is the hole u05 exists to close — a
   * 4/5-used trial admitting a fifty-item batch because `canCreatePost`
   * answered "yes, one more".
   *
   * Why whole-batch: this route's own header, property 1. A creator with three
   * slots who stages ten would "succeed three times and be refused seven,
   * having already committed three rows they cannot undo in one press." The
   * day cap beside it already refuses whole, so truncating on the trial would
   * make the same "too many" answer differ by which ceiling you hit.
   */
  it("at 4/5 used, a 50-item batch is refused WHOLE, with the shortfall", async () => {
    store.trialPostsPublished = 4;

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    // Nothing committed. A row with a videoId is the exploit: the PATCH that
    // promotes it skips its plan gate when the video is already attached.
    expect(store.rows).toHaveLength(0);
    expect(res.status).toBe(409);
    const body = await res.json();
    // 50 staged, 1 slot left => 49 short. The QUANTITY is the point; a yes/no
    // gate would have admitted all fifty.
    expect(body.shortfallPosts).toBe(49);
  });

  it("at a full trial, a 50-item batch is refused WHOLE against the five", async () => {
    store.trialPostsPublished = 0;

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    expect(store.rows).toHaveLength(0);
    expect(res.status).toBe(409);
    const body = await res.json();
    // Five slots, fifty staged => 45 short. Proves the ceiling is the trial's
    // five and not the plan's day cap, which resolves to 100 for a trialing
    // creator and would have made this 0.
    expect(body.shortfallPosts).toBe(45);
  });

  it("already-planned replays do not consume remaining trial slots", async () => {
    // THE PROPERTY THAT SURVIVES THE SHAPE CHANGE, and the reason this case is
    // kept rather than folded into the one above: a replay of a row this run
    // already committed must NOT be re-counted against the budget. If it were,
    // a retry of a partly-committed batch would get poorer every attempt.
    store.trialPostsPublished = 4; // 1 slot left
    for (const [ref, postId] of [["r0", "already-0"], ["r1", "already-1"]]) {
      await batchOps.current.create({
        data: {
          userId: "creator-1",
          flow: "batch-plan",
          batchRunId: BATCH_RUN_ID,
          ref,
          postId,
        },
      });
    }

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    expect(res.status).toBe(409);
    const body = await res.json();
    // 48 NEW items against 1 slot => 47 short. NOT 49: the two replayed refs
    // are excluded before the batch is measured. That difference is the whole
    // assertion.
    expect(body.shortfallPosts).toBe(47);
  });

  it("counts a QUEUED post against the budget too — 3 published + 2 scheduled is spent", async () => {
    // The seam between this unit and U03. Nothing has published five times, so
    // a route reading only the PUBLISHED meter admits the batch; the five slots
    // are nonetheless spoken for, and the rows this route mints carry their
    // `videoId`, so the PATCH that promotes them skips its own gate.
    store.trialPostsPublished = 3;
    store.trialPostsInFlight = 2;

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    expect(store.rows).toHaveLength(0);
    expect(res.status).toBe(403);
  });

  it("still plans VIDEOLESS shells for a used-up trial — they have never metered on any path", async () => {
    // A planner shell carries no video, so it cannot publish; attaching one
    // later goes through PATCH /api/posts/[id], whose own `canCreatePost` gate
    // fires exactly because the row has no `videoId` yet. Refusing these here
    // would invent a cap no other create path applies — `POST /api/posts/draft`
    // does not call `canCreatePost` at all.
    store.trialPostsPublished = 5;

    const res = await route.POST(
      planReq({
        items: [
          { ref: "a", scheduledAt: soon() },
          { ref: "b", scheduledAt: soon() },
        ],
      }),
    );

    // 200, not 201: the route settled on the 200-family success shape during
    // the 2026-08-26 catch-up reconciliation (57 V2 cases pin it, and the live
    // caller reads `res.ok`). The PROPERTY here is untouched — a videoless
    // shell is still planned for a used-up trial, because it has never metered
    // on any create path.
    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(2);
    expect(store.rows.every((r) => !r.videoId)).toBe(true);
  });
});
