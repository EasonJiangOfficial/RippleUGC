/**
 * `POST /api/posts/batch-plan` — THERE IS NO TRIAL POST CAP HERE. (U05)
 *
 * ⚠️ RENAMED FROM `u05-batch-plan-trial-cap.test.ts` AND INVERTED, 2026-08-31.
 * Owner: *"shorten this to trial ends in 7 days, also what do you mean
 * whichever one comes first, it should be 7 days, theres no 5 posts and the
 * trial is over, the person can use normal api posting, they have enough
 * credits for 5 boosted posts"*. The filename carried the retired rule, so it
 * moved with `git mv` rather than being deleted and rewritten.
 *
 * ═══ WHAT U05 ORIGINALLY CLOSED, AND WHY IT NO LONGER NEEDS CLOSING ════════
 * The route's only quota read was `remainingPostsToday` — a trialing creator
 * resolves to MAX, so that answers 100 — and the trial's "five videos and then
 * choose a plan" rule was never consulted here. The exploit was real WHILE
 * five posts ended a trial: the rows this route mints may already carry their
 * `videoId`, and the PATCH that promotes such a row gates on
 * `if (videoId && !post.videoId)`, so a row that arrives with its video is
 * structurally past every later gate. Fifty batch rows were fifty posts the
 * creator had not paid for.
 *
 * They had not paid for them then and they have not now — the difference is
 * that Ripple's posting partnership covers API posting on EVERY plan, so those
 * fifty rows cost nothing and the owner has said a trialing creator may have
 * them. So `remainingTrialPosts`, `trialPostBudgetExtraReason` and the 403/409
 * ceiling are deleted from the route.
 *
 * ⛔ THE CASES ARE INVERTED, NOT DELETED. Each one keeps its fixture and its
 * name's subject and asserts the batch is PLANNED — because "a batch of fifty
 * from a five-post trial is refused" is precisely what a future reader would
 * re-add from this file's own history. What is NOT inverted is the LAPSED
 * trial: that is still refused, on the clock, and is pinned at the bottom.
 *
 * ⚠️ `@/lib/plan` IS DELIBERATELY NOT MOCKED. The trial rule is the subject of
 * these tests; stubbing `canCreatePost` would assert the route calls a fake,
 * not that a used-up trial is actually refused. The REAL `canCreatePost`, the
 * REAL `needsTrialDecision`/`isTrialFunded` predicates and the REAL
 * `TRIAL_FREE_POSTS` constant all run here, over a fake Prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { PLAN_LIMITS } from "@/lib/plan-features";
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

/**
 * A full day of items, every one carrying an already-uploaded video.
 *
 * ⬅️ WAS 50 until 2026-10-21. Fifty was picked to dwarf the old five-post
 * trial budget while staying under MAX's 100-a-day cap (a trialing creator
 * resolves to MAX). The pre-V2 caps are back (owner: "Old plans exactly"), so
 * MAX is 40 a day and fifty now trips the DAY cap — a different rule from the
 * one this file pins. The batch is the day cap itself: still eight times the
 * old trial budget, and read from the table rather than typed.
 */
const BATCH = PLAN_LIMITS.max.postsPerDay;
const fiftyVideoedItems = () =>
  Array.from({ length: BATCH }, (_, i) => ({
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

describe("POST /api/posts/batch-plan — no trial post cap", () => {
  it("plans the batch once the trial's five are posted — publishing is free", async () => {
    // ⛳ THE OWNER'S OWN CASE: five published videos, days left on the clock,
    // and a fifty-item batch. Every row is planned.
    store.trialPostsPublished = 5;

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(BATCH);
  });

  /**
   * ── INVERTED, NOT DELETED (2026-08-31) ───────────────────────────────────
   *
   * These four cases have now been written three ways: per-item truncation
   * (V2), whole-batch refusal with a `shortfallPosts` quantity (owner ruling,
   * 2026-08-26), and — since the owner deleted the post bound — no refusal at
   * all. The fixtures are kept EXACTLY as they were, because each names a
   * boundary a reader might re-add a ceiling at, and each now asserts the
   * batch lands whole.
   *
   * ⛔ `shortfallPosts` IS ASSERTED ABSENT, not merely un-checked. A ceiling
   * re-added anywhere on this path would have to reintroduce that field or a
   * 403/409, and both are pinned against below.
   */
  it("at 4/5 used, a full day's batch is planned WHOLE, with no shortfall", async () => {
    store.trialPostsPublished = 4;

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(BATCH);
    expect((await res.json()).shortfallPosts).toBeUndefined();
  });

  it("at a fresh trial, a full day's batch is planned WHOLE", async () => {
    store.trialPostsPublished = 0;

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(BATCH);
  });

  it("already-planned replays are still not double-minted", async () => {
    // THE PROPERTY THAT SURVIVES EVERY SHAPE CHANGE: a replay of a row this
    // run already committed is reported, not re-created. It used to matter
    // because re-counting made each retry poorer; it still matters because
    // re-creating would mint a second row for one clip.
    store.trialPostsPublished = 4;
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

    expect(res.status).toBe(200);
    // BATCH staged, 2 already committed => BATCH - 2 new rows.
    expect(store.rows).toHaveLength(BATCH - 2);
  });

  it("a QUEUED post does not block the batch either — 3 published + 2 scheduled", async () => {
    // The seam between this unit and U03. Five slots "spoken for" used to
    // refuse the batch outright; there are no slots now.
    store.trialPostsPublished = 3;
    store.trialPostsInFlight = 2;

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(BATCH);
  });

  it("⛳ a LAPSED trial is REFUSED 403 — the gap this file filed is closed", async () => {
    // ⬅️ INVERTED 2026-08-31, NOT DELETED. It read "a LAPSED trial collapses to
    // the FREE day cap, not to unlimited" and asserted THREE rows landed, with
    // a note filing the hole rather than widening the pass that found it:
    //
    //   *"AND IT IS A REAL GAP, FILED RATHER THAN WIDENED HERE: this route
    //   never calls `canCreatePost`, so the decision wall `needsTrialDecision`
    //   puts in front of every other create path is absent, and a lapsed trial
    //   can plan 3 rows a day on a tier V2 says no longer exists."*
    //
    // The gap is real and now closed. A batch row is minted WITH its `videoId`
    // attached, so it never crosses `PATCH /api/posts/[id]`'s
    // `videoId && !post.videoId` branch — the one place the design puts
    // `canCreatePost` for a row that has become able to publish (see the
    // VIDEOLESS case directly below, which relies on exactly that branch). The
    // creator could therefore write targets onto a planned row and publish on
    // the free API rail with no trial check anywhere in between.
    //
    // ⚠️ WHAT IS *NOT* INVERTED, AND MUST NOT BE: the original observation that
    // the OLD 403 never fired here. `remainingTrialPosts` answered `Infinity`
    // whenever `isTrialFunded` was false — which a lapsed trial is — so nothing
    // is being "restored". This refusal is new, and it is the trial CLOCK
    // (`needsTrialDecision` → `isTrialOver`), never a post count.
    store.trialPostsPublished = 0;
    store.user = {
      ...TRIALING_USER,
      trialEndsAt: new Date(Date.now() - 24 * 3600_000),
    };

    const res = await route.POST(planReq({ items: fiftyVideoedItems() }));

    expect(res.status).toBe(403);
    expect(((await res.json()) as { upgradeRequired?: boolean }).upgradeRequired).toBe(
      true,
    );
    // The WHOLE batch, and before the first insert — not a three-row prefix.
    expect(store.rows).toHaveLength(0);
  });

  it("still plans VIDEOLESS shells — they have never metered on any path", async () => {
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
