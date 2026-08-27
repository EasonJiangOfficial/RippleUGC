/**
 * POST /api/posts — A REPLAYED BATCH ITEM MUST NOT SCHEDULE A SECOND POST.
 *
 * ═══ THE DEFECT (Codex gpt-5.6-sol, 2026-08, HIGH, confirmed) ══════════════
 *   "A response-path network failure after POST /api/posts commits is labeled
 *    retryable. The retry creates a new ScheduledPost.id, so the debit's
 *    post-ID idempotency key is also new. The same logical video is scheduled
 *    and charged again."
 *
 * The debit is posted by `lib/scheduling/hooks.ts` INSIDE the insert's
 * transaction, one per created row, keyed on `scheduledPostChargeKey(postId)`.
 * That key can only dedupe repeats of the SAME row's charge — a second row is a
 * second key and therefore a second debit, by construction. So the only place
 * this can be stopped is BEFORE the insert, which is what these tests pin:
 *
 *   ONE ROW CREATED ⇒ ONE DEBIT. The two are the same statement here, because
 *   the charge is per created row and cannot happen without one.
 *
 * The identity is the client's `(batchRunId, batchItemRef)`, scoped to the
 * session user by the route — never `videoId` (a repost is legitimate) and
 * never a per-attempt request id (it changes on the retry, which is the bug).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({
  videos: new Map<string, any>(),
  accounts: new Map<string, any>(),
  campaigns: new Map<string, any>(),
  posts: [] as any[],
  seq: 0,
  /** Suspends every insert, so two requests can be genuinely in flight at once. */
  gate: null as Promise<void> | null,
}));

/** The idempotency store, in memory. The REAL key-building module runs on top. */
const kv = vi.hoisted(() => new Map<string, string>());
/**
 * The DURABLE half — a `batchOperation` delegate with a real unique constraint.
 * The Redis lease above and this table cover different failures: the lease
 * catches two CONCURRENT submits, this catches a SEQUENTIAL retry at any
 * distance in time, including after the 15-minute lease has expired.
 */
const batchOps = vi.hoisted(
  () => ({ current: null as unknown as FakeBatchOperationDelegate }),
);
const rateLimited = vi.hoisted(() => ({ current: false }));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/plan", () => ({
  canCreatePost: async () => ({ allowed: true }),
  incrementPostUsage: async () => {},
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: (user: { plan?: string } | null | undefined) => user?.plan ?? "FREE",
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () =>
    rateLimited.current
      ? { allowed: false, remaining: 0, retryAfterSec: 30 }
      : { allowed: true, remaining: 29, retryAfterSec: 0 },
  // Honours the ONE flag the atomic claim rests on: `SET … NX` must answer null
  // when the key is already held. A mock that always said "OK" would let two
  // callers both believe they hold the claim — the defect, made invisible.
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
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(async () => {}) },
  enqueuePostReminder: vi.fn(async () => {}),
}));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn(async () => {}) }));

vi.mock("@/lib/prisma", async () => {
  const { createFakeBatchOperationDelegate } = await import(
    "@/lib/idempotency/__tests__/fake-batch-operation"
  );
  batchOps.current = createFakeBatchOperationDelegate();
  const genId = () => `post-${++store.seq}`;
  const prismaStub: Record<string, unknown> = {
    user: {
      findUnique: vi.fn(async () => ({
        plan: "FREE",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: true,
      })),
    },
    video: {
      findFirst: vi.fn(async ({ where }: any) => {
        const v = store.videos.get(where.id);
        return v && v.userId === where.userId ? v : null;
      }),
    },
    connectedAccount: {
      findMany: vi.fn(async ({ where }: any) =>
        [...store.accounts.values()].filter(
          (a) =>
            where.id.in.includes(a.id) &&
            a.userId === where.userId &&
            a.disconnectedAt === null,
        ),
      ),
      // `count` backs the accounts-gate
      // (lib/posts/require-linked-account-campaign.ts) — satisfied by
      // default so this suite (batch-idempotency) is unaffected.
      count: vi.fn(async () => 1),
    },
    campaign: { findFirst: vi.fn(async () => null) },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        if (store.gate) await store.gate;
        const id = genId();
        const targets = (data.targets?.create ?? []).map((t: any, i: number) => ({
          id: `${id}-t${i}`,
          ...t,
        }));
        const rec = { id, ...data, targets, campaign: null, user: { name: "C", email: "c@x" } };
        store.posts.push(rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const p = store.posts.find((x) => x.id === where.id);
        if (p) Object.assign(p, data);
        return p;
      }),
      // The review-link auto-mint runs on the create tail and is `...Safe` —
      // it swallows its own failures. Stubbed to "no such row" so it declines
      // quietly instead of logging a TypeError over every test's output.
      findUnique: vi.fn(async () => null),
    },
    batchOperation: batchOps.current,
  };
  // ⚠️ THIS FAKE TRANSACTION ROLLS BACK, AND IT HAS TO. The durable identity is
  // written in the SAME transaction as the post, so the P2002 that refuses a
  // duplicate must take the post insert down with it. A fake that committed the
  // post anyway would let a test see two rows where Postgres produces one, and
  // would have made the whole constraint look broken.
  //
  // ⚠️ AND IT ROLLS BACK ITS OWN WRITES ONLY. This used to truncate
  // `store.posts` back to a length captured on entry, which is correct for one
  // transaction at a time and WRONG the moment two overlap: the concurrent
  // case below starts both with the same mark, so the loser's rollback deleted
  // the WINNER's committed row as well and the suite saw zero posts where
  // Postgres produces one. Tracking the ids this call inserted is what a real
  // rollback does — it unwinds this transaction, not everyone else's.
  prismaStub.$transaction = async (fn: (tx: unknown) => unknown) => {
    const mine: string[] = [];
    const scheduledPost = prismaStub.scheduledPost as {
      create: (args: unknown) => Promise<{ id: string }>;
    };
    const txClient = {
      ...prismaStub,
      scheduledPost: {
        ...scheduledPost,
        create: async (args: unknown) => {
          const rec = await scheduledPost.create(args);
          mine.push(rec.id);
          return rec;
        },
      },
    };
    try {
      return await fn(txClient);
    } catch (err) {
      for (const id of mine) {
        const i = store.posts.findIndex((p) => p.id === id);
        if (i >= 0) store.posts.splice(i, 1);
      }
      throw err;
    }
  };
  return { prisma: prismaStub };
});

const route = await import("@/app/api/posts/route");

/**
 * One batch item's request. `batchRunId` + `batchItemRef` are what the batch
 * run sends; everything else is a normal single-post body.
 */
function batchItemReq(
  over: { batchRunId?: string; batchItemRef?: string; videoId?: string } = {},
) {
  return new NextRequest("https://t/api/posts", {
    method: "POST",
    body: JSON.stringify({
      batchRunId: "run-1",
      batchItemRef: "r1",
      videoId: "vid-1",
      description: "hello",
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      accountIds: ["acc-1"],
      ...over,
    }),
  });
}

beforeEach(() => {
  store.videos.clear();
  store.accounts.clear();
  store.campaigns.clear();
  store.posts.length = 0;
  store.seq = 0;
  store.gate = null;
  kv.clear();
  batchOps.current.clear();
  rateLimited.current = false;
  store.videos.set("vid-1", { id: "vid-1", userId: "creator-1", storagePath: "p" });
  store.videos.set("vid-2", { id: "vid-2", userId: "creator-1", storagePath: "p2" });
  store.accounts.set("acc-1", {
    id: "acc-1",
    userId: "creator-1",
    platform: "INSTAGRAM",
    disconnectedAt: null,
  });
});

// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ a replayed (batchRunId, ref) creates ONE post and ONE debit", () => {
  it("the second identical request creates NOTHING and returns the ORIGINAL id", async () => {
    const first = await route.POST(batchItemReq());
    expect(first.status).toBe(201);
    const originalId = (await first.json()).id as string;
    expect(store.posts).toHaveLength(1);

    // The retry the creator presses after the first response was lost.
    const second = await route.POST(batchItemReq());

    expect(second.status).toBe(200);
    const body = await second.json();
    expect(body.id).toBe(originalId);
    expect(body.idempotentReplay).toBe(true);

    // ⛳ THE ASSERTION THAT IS THE WHOLE FIX. One row exists, so exactly one
    // `PREMIUM_POST` debit was ever posted — the charge lives inside this
    // insert's transaction and cannot occur without it.
    expect(store.posts).toHaveLength(1);
  });

  it("the replay does not even reach the insert", async () => {
    await route.POST(batchItemReq());
    const before = (await import("@/lib/prisma")).prisma as any;
    before.scheduledPost.create.mockClear();

    await route.POST(batchItemReq());

    expect(before.scheduledPost.create).not.toHaveBeenCalled();
  });
});

/**
 * ═══ THE WINDOW REDIS COULD NOT CLOSE (owner-approved, 2026-08-11) ════════
 *
 * lib/idempotency/batch-operations.ts states its own residual risk exactly: the
 * claim is a LEASE, not a record. A process that dies BETWEEN the Postgres
 * commit and the lease upgrade leaves only a sentinel, and the sentinel EXPIRES
 * after 15 minutes. Every test above is inside that window. These are outside
 * it — the whole Redis store is wiped, which is strictly worse than an expiry —
 * and they are what the `@@unique([userId, flow, batchRunId, ref])` table exists
 * for.
 */
describe("⛳ the DURABLE identity survives the lease", () => {
  it("a retry AFTER the lease is gone still returns the original post, and creates none", async () => {
    const first = await route.POST(batchItemReq());
    expect(first.status).toBe(201);
    const originalId = (await first.json()).id as string;
    expect(store.posts).toHaveLength(1);

    // The process died, or 15 minutes passed, or Redis was flushed. Under the
    // Redis-only design this retry created a SECOND post and a SECOND debit.
    kv.clear();

    const retry = await route.POST(batchItemReq());

    expect(retry.status).toBe(200);
    const body = await retry.json();
    expect(body.id).toBe(originalId);
    expect(body.idempotentReplay).toBe(true);
    expect(store.posts).toHaveLength(1);
  });

  it("the CONSTRAINT is load-bearing: even a lost DB read cannot mint a second row", async () => {
    const first = await route.POST(batchItemReq());
    const originalId = (await first.json()).id as string;
    kv.clear();

    // Force the pre-flight replay read to miss, so the request runs all the way
    // to the insert. Only the unique index can stop it now — which is the point:
    // the protection must not depend on a read succeeding.
    const findUnique = batchOps.current.findUnique;
    const spy = vi
      .spyOn(batchOps.current, "findUnique")
      .mockImplementationOnce(async () => null);

    const retry = await route.POST(batchItemReq());
    spy.mockRestore();
    void findUnique;

    // P2002 fired inside the transaction and took the post and its debit with
    // it, and the route answered with the row that already existed.
    expect(retry.status).toBe(200);
    expect((await retry.json()).id).toBe(originalId);
    expect(store.posts).toHaveLength(1);
    expect(batchOps.current.rows).toHaveLength(1);
  });

  it("writes the durable row with the SAME identity the Redis key uses", async () => {
    await route.POST(batchItemReq({ batchRunId: "run-9", batchItemRef: "r7" }));

    expect(batchOps.current.rows).toHaveLength(1);
    const row = batchOps.current.rows[0];
    expect(row.userId).toBe("creator-1");
    // ⚠️ `flow` IS PART OF THE KEY. It is in the Redis key (`bop:${flow}:…`) and
    // must be in the durable one, or a batch-PLAN item with the same ref would
    // answer a batch-POST item as a replay and silently drop a post.
    expect(row.flow).toBe("batch-post");
    expect(row.batchRunId).toBe("run-9");
    expect(row.ref).toBe("r7");
    expect(row.postId).toBe(store.posts[0].id);
  });

  it("a DIFFERENT ref writes a DIFFERENT durable row — no false replay", async () => {
    await route.POST(batchItemReq({ batchItemRef: "r1" }));
    kv.clear();
    await route.POST(batchItemReq({ batchItemRef: "r2", videoId: "vid-2" }));

    expect(store.posts).toHaveLength(2);
    expect(batchOps.current.rows.map((r) => r.ref)).toEqual(["r1", "r2"]);
  });
});

describe("the identity is the operation, not the video", () => {
  it("⛳ the SAME video under a NEW ref is a real second post — reposts are legitimate", async () => {
    // Codex was explicit that a videoId-keyed guard is too broad. A creator
    // scheduling the same clip twice must get two posts.
    await route.POST(batchItemReq({ batchItemRef: "r1" }));
    await route.POST(batchItemReq({ batchItemRef: "r2" }));

    expect(store.posts).toHaveLength(2);
  });

  it("a DIFFERENT run with the same ref is a different operation", async () => {
    await route.POST(batchItemReq({ batchRunId: "run-1" }));
    await route.POST(batchItemReq({ batchRunId: "run-2" }));

    expect(store.posts).toHaveLength(2);
  });

  it("a single-post caller sends neither field and is untouched by any of this", async () => {
    const res = await route.POST(
      new NextRequest("https://t/api/posts", {
        method: "POST",
        body: JSON.stringify({
          videoId: "vid-1",
          description: "hello",
          scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
          accountIds: ["acc-1"],
        }),
      }),
    );
    expect(res.status).toBe(201);
    expect(kv.size).toBe(0);
  });
});

describe("only a COMMITTED operation claims the key", () => {
  it("⛳ a 429 claims nothing, and the retry then succeeds", async () => {
    // A pre-commit refusal must stay freely retryable — Codex: "only a
    // successfully committed operation should claim the idempotency key;
    // pre-commit refusals can still retry normally."
    rateLimited.current = true;
    const refused = await route.POST(batchItemReq());
    expect(refused.status).toBe(429);
    expect(store.posts).toHaveLength(0);
    expect(kv.size).toBe(0);

    rateLimited.current = false;
    const retried = await route.POST(batchItemReq());

    expect(retried.status).toBe(201);
    expect(store.posts).toHaveLength(1);
  });

  it("⛳ two CONCURRENT submits of the same item create ONE post", async () => {
    // The replay GET at the top of the handler cannot see a request that has not
    // written yet, so BOTH attempts pass it. Only the `SET NX` taken immediately
    // before the insert can separate them — and the loser must not be handed a
    // fabricated success.
    let release!: () => void;
    store.gate = new Promise<void>((r) => (release = r));

    const a = route.POST(batchItemReq());
    await new Promise((r) => setTimeout(r, 10));
    const b = route.POST(batchItemReq());
    await new Promise((r) => setTimeout(r, 10));
    release();
    const [ra, rb] = await Promise.all([a, b]);

    expect(store.posts).toHaveLength(1);
    const statuses = [ra.status, rb.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect((await rb.json()).reason).toBe("in-flight");
  });

  it("a refusal that creates nothing (unknown video ⇒ 404) leaves the key free", async () => {
    const missing = await route.POST(batchItemReq({ videoId: "vid-nope" }));
    expect(missing.status).toBe(404);
    expect(kv.size).toBe(0);

    // Same operation id, now with a video that exists: it must go through.
    const ok = await route.POST(batchItemReq());
    expect(ok.status).toBe(201);
    expect(store.posts).toHaveLength(1);
  });
});
