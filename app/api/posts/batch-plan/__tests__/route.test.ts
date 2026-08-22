/**
 * POST /api/posts/batch-plan — the two properties the route exists for.
 *
 *   1. REFUSED AS ONE THING. 50 succeed, 51 are refused with ONE sentence, and
 *      a day cap that cannot fit the batch refuses ALL of it with a shortfall —
 *      never a committed prefix.
 *   2. COMMITTED AS ONE THING. A replayed batchRunId creates NO duplicate rows,
 *      and a failure mid-transaction leaves NO half-batch.
 *
 * Self-contained mocks; the transaction is modelled honestly — `$transaction`
 * over an array either applies every queued create or applies none, which is
 * what the real one does.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({
  seq: 0,
  posts: [] as Array<Record<string, unknown>>,
  claims: [] as Array<{
    userId: string;
    flow: string;
    batchRunId: string;
    ref: string;
    postId: string;
  }>,
  /** Set to a ref that should blow up mid-transaction. */
  failOnRef: null as string | null,
  remaining: null as number | null,
  campaign: { id: "camp-1", userId: "u1", brandId: null } as Record<
    string,
    unknown
  > | null,
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "u1", error: null })),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/campaigns/creator-scope", () => ({
  isOrgRootBrandCampaign: (c: { userId: string; brandId: string | null }) =>
    c.brandId !== null && c.userId === c.brandId,
}));
vi.mock("@/lib/plan", () => ({
  remainingPostsToday: vi.fn(async () => store.remaining),
}));

/**
 * A queued `scheduledPost.create` — a THUNK, so nothing is written until
 * `$transaction` runs it. That is what makes the all-or-nothing test real
 * rather than an assertion about a mock.
 */
type Queued = () => { id: string };

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findFirst: vi.fn(async () => store.campaign),
    },
    batchOperation: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            userId: string;
            flow: string;
            batchRunId: string;
            ref: { in: string[] };
          };
        }) =>
          store.claims
            .filter(
              (c) =>
                c.userId === where.userId &&
                c.flow === where.flow &&
                c.batchRunId === where.batchRunId &&
                where.ref.in.includes(c.ref),
            )
            .map((c) => ({ ref: c.ref, postId: c.postId })),
      ),
    },
    scheduledPost: {
      create: vi.fn(({ data }: { data: Record<string, unknown> }): Queued => {
        return () => {
          const claim = (
            data.batchOperations as {
              create: {
                userId: string;
                flow: string;
                batchRunId: string;
                ref: string;
              };
            }
          ).create;
          if (store.failOnRef === claim.ref) {
            throw new Error("insert blew up");
          }
          // The database's unique key, modelled.
          if (
            store.claims.some(
              (c) =>
                c.userId === claim.userId &&
                c.flow === claim.flow &&
                c.batchRunId === claim.batchRunId &&
                c.ref === claim.ref,
            )
          ) {
            throw Object.assign(new Error("unique"), { code: "P2002" });
          }
          const id = `post-${++store.seq}`;
          store.posts.push({ id, ...data });
          store.claims.push({ ...claim, postId: id });
          return { id };
        };
      }),
    },
    // ⛳ ALL OR NOTHING. Everything queued is applied against a SNAPSHOT; a
    // throw anywhere restores it, so a failed batch leaves no rows and no
    // claims behind — exactly what the real transaction guarantees.
    $transaction: vi.fn(async (queued: Queued[]) => {
      const postsBefore = [...store.posts];
      const claimsBefore = [...store.claims];
      const seqBefore = store.seq;
      try {
        return queued.map((run) => run());
      } catch (err) {
        store.posts = postsBefore;
        store.claims = claimsBefore;
        store.seq = seqBefore;
        throw err;
      }
    }),
  },
}));

const { POST } = await import("@/app/api/posts/batch-plan/route");

function body(count: number, over: Record<string, unknown> = {}) {
  return {
    batchRunId: "run-1",
    items: Array.from({ length: count }, (_, i) => ({
      ref: `item-${i}`,
      videoId: `vid-${i}`,
      description: "",
      scheduledAt: new Date(
        Date.UTC(2026, 8, 1, 9) + i * 4 * 3_600_000,
      ).toISOString(),
    })),
    ...over,
  };
}

function post(payload: unknown) {
  return POST(
    new NextRequest("http://localhost/api/posts/batch-plan", {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  store.seq = 0;
  store.posts = [];
  store.claims = [];
  store.failOnRef = null;
  store.remaining = null;
  store.campaign = { id: "camp-1", userId: "u1", brandId: null };
  vi.clearAllMocks();
});

describe("the batch is refused AS ONE THING", () => {
  it("plans 50 in one press", async () => {
    const res = await post(body(50));
    expect(res.status).toBe(201);
    const json = (await res.json()) as { outcomes: { status: string }[] };
    expect(json.outcomes).toHaveLength(50);
    expect(json.outcomes.every((o) => o.status === "planned")).toBe(true);
    expect(store.posts).toHaveLength(50);
    expect(store.claims).toHaveLength(50);
  });

  it("⛳ refuses 51 with ONE sentence and creates NOTHING", async () => {
    const res = await post(body(51));
    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string; reason: string };
    expect(json.reason).toBe("TOO_MANY_ITEMS");
    expect(typeof json.error).toBe("string"); // one sentence, not a field map
    expect(json.error).toContain("Take out 1");
    expect(store.posts).toHaveLength(0);
  });

  it("⛳ the day cap refuses the WHOLE batch with a shortfall, not a prefix", async () => {
    store.remaining = 3;
    const res = await post(body(10));
    expect(res.status).toBe(409);
    const json = (await res.json()) as {
      reason: string;
      shortfallPosts: number;
      error: string;
    };
    expect(json.reason).toBe("DAILY_POST_CAP");
    expect(json.shortfallPosts).toBe(7);
    expect(json.error).toContain("Take out 7");
    // NOT three committed rows and seven refusals.
    expect(store.posts).toHaveLength(0);
    expect(store.claims).toHaveLength(0);
  });

  it("a videoless batch never asks the day cap and is never refused by it", async () => {
    const { remainingPostsToday } = await import("@/lib/plan");
    store.remaining = 0;
    const items = Array.from({ length: 50 }, (_, i) => ({
      ref: `plain-${i}`,
      scheduledAt: "2026-09-01T09:00:00.000Z",
    }));
    const res = await post({ batchRunId: "run-1", items });
    expect(res.status).toBe(201);
    expect(store.posts).toHaveLength(50);
    // Not even queried — a free batch costs no round trip.
    expect(remainingPostsToday).not.toHaveBeenCalled();
  });

  it("refuses the WHOLE batch when any campaign in play is not the creator's", async () => {
    store.campaign = null;
    const res = await post(body(5, { campaignId: "someone-elses" }));
    expect(res.status).toBe(404);
    expect(store.posts).toHaveLength(0);
  });
});

describe("the batch is COMMITTED as one thing", () => {
  it("⛳ a replayed batchRunId creates NO duplicate rows", async () => {
    const first = await post(body(50));
    expect(first.status).toBe(201);
    const firstIds = (
      (await first.json()) as { outcomes: { postId: string }[] }
    ).outcomes.map((o) => o.postId);
    expect(store.posts).toHaveLength(50);

    // The identical request again — a Retry after a dropped response.
    const second = await post(body(50));
    expect(second.status).toBe(201);
    const json = (await second.json()) as {
      outcomes: { postId: string; replayed?: boolean }[];
    };
    // Still 50 rows in total, and they are the SAME 50.
    expect(store.posts).toHaveLength(50);
    expect(json.outcomes.map((o) => o.postId)).toEqual(firstIds);
    expect(json.outcomes.every((o) => o.replayed === true)).toBe(true);
  });

  it("a replay is never refused by a day cap its own first attempt consumed", async () => {
    await post(body(10));
    expect(store.posts).toHaveLength(10);
    // The cap has since run out — but these rows already exist and reporting
    // them creates nothing.
    store.remaining = 0;
    const res = await post(body(10));
    expect(res.status).toBe(201);
    expect(store.posts).toHaveLength(10);
  });

  it("a MIXED batch replays what exists and plans only what is genuinely new", async () => {
    await post(body(3));
    expect(store.posts).toHaveLength(3);
    const res = await post(body(5)); // items 0-2 exist, 3-4 are new
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      outcomes: { ref: string; replayed?: boolean }[];
    };
    expect(store.posts).toHaveLength(5);
    expect(json.outcomes.filter((o) => o.replayed).map((o) => o.ref)).toEqual([
      "item-0",
      "item-1",
      "item-2",
    ]);
  });

  it("a DIFFERENT batchRunId is a different press and does get new rows", async () => {
    await post(body(3));
    await post(body(3, { batchRunId: "run-2" }));
    expect(store.posts).toHaveLength(6);
  });

  it("⛳ a partial failure mid-run leaves NO half-batch", async () => {
    store.failOnRef = "item-25";
    const res = await post(body(50));
    expect(res.status).toBe(500);
    // Not 25 rows. Not 49. NONE.
    expect(store.posts).toHaveLength(0);
    expect(store.claims).toHaveLength(0);
  });

  it("a concurrent double-POST is answered 409, and nothing partial survives", async () => {
    // The first press won the race and claimed every ref between our replay
    // read and our insert.
    for (let i = 0; i < 3; i += 1) {
      store.claims.push({
        userId: "u1",
        flow: "batch-plan",
        batchRunId: "run-1",
        ref: `item-${i}`,
        postId: `winner-${i}`,
      });
    }
    // Force the replay read to miss (simulating the race) by asking under a
    // ref set the reader has not seen committed yet.
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.batchOperation.findMany).mockResolvedValueOnce(
      [] as never,
    );
    const res = await post(body(3));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already being created");
    expect(store.posts).toHaveLength(0);
  });
});

describe("the wire contract", () => {
  it("requires a batchRunId — there is no degraded identity", async () => {
    const { batchRunId: _drop, ...rest } = body(2);
    const res = await post(rest);
    expect(res.status).toBe(400);
    expect(store.posts).toHaveLength(0);
  });

  it("gives every row a distinct sortOrder and its own instant", async () => {
    await post(body(50));
    const orders = store.posts.map((p) => p.sortOrder);
    expect(new Set(orders).size).toBe(50);
    const times = store.posts.map((p) => (p.scheduledAt as Date).getTime());
    expect(new Set(times).size).toBe(50);
  });

  it("⛳ an explicit null campaignId stays null; an absent one follows the batch", async () => {
    await post({
      batchRunId: "run-1",
      campaignId: "camp-1",
      items: [
        { ref: "a", scheduledAt: "2026-09-01T09:00:00.000Z", campaignId: null },
        { ref: "b", scheduledAt: "2026-09-01T13:00:00.000Z" },
      ],
    });
    expect(store.posts[0].campaignId).toBeNull();
    expect(store.posts[1].campaignId).toBe("camp-1");
  });

  it("never mints the editor-hold phase", async () => {
    await post(body(2));
    expect(store.posts.every((p) => p.creativePhase === "NOT_STARTED")).toBe(
      true,
    );
  });
});
