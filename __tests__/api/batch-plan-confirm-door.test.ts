/**
 * `POST /api/posts/batch-plan` with `{ proposalId }` — THE CONFIRM DOOR.
 *
 * The button that turns a stored Ask-agent proposal into real planner rows. The
 * two properties this file exists for, both reproduced RED before the door was
 * built:
 *
 *   ① A SECOND CONFIRM MINTS NOTHING. Not "usually nothing" — nothing, even
 *      when the second click carries a SHORTER exclude list. That case is the
 *      one the per-item `(userId, flow, batchRunId, ref)` record CANNOT catch:
 *      a ref excluded the first time has no record, so without the
 *      `"applied"` replay the second click mints it. Verified by removing that
 *      replay and watching a second row appear.
 *
 *   ② AN EXPIRED PROPOSAL PLANS NOTHING AND SAYS SO. 410, one plain sentence,
 *      never a partial apply, and never rebuilt from anything the client sent —
 *      the client can only send an id.
 *
 * ⚠️ THE REAL `lib/inspiration/ask-proposal.ts` RUNS HERE, against an in-memory
 * Redis that honours `SET … NX`. Stubbing the store would stub out the pre-write
 * claim, which is the entire double-confirm mechanism.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({ rows: [] as any[], seq: 0 }));
const kv = vi.hoisted(() => new Map<string, string>());
const batchOps = vi.hoisted(
  () => ({ current: null as unknown as FakeBatchOperationDelegate }),
);
/** Flipped per test to prove the CLICK-TIME re-authorisation actually runs. */
const gates = vi.hoisted(() => ({
  softwareFeature: null as null | { status: number },
  impersonating: false,
  remainingToday: 100,
  linkedAccounts: 1,
}));
const linkMock = vi.hoisted(() => vi.fn(async () => ({ id: "post" })));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 19, retryAfterSec: 0 }),
  // `SET … NX` must answer null when the key exists — that single behaviour is
  // what makes `claimAskProposal` a claim rather than a suggestion.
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
vi.mock("@/lib/plan", async () => {
  const { NextResponse } = await import("next/server");
  return {
    EFFECTIVE_PLAN_SELECT: {},
    effectivePlan: () => "PRO",
    remainingPostsToday: async () => ({
      limit: 100,
      usedToday: 100 - gates.remainingToday,
      remaining: gates.remainingToday,
    }),
    remainingTrialPosts: async () => ({ limit: Infinity, used: 0, remaining: Infinity }),
    trialPostBudgetSpentReason: () => "spent",
    trialPostBudgetExtraReason: () => "extra",
    requireSoftwareFeatureUser: async () =>
      gates.softwareFeature
        ? {
            userId: null,
            error: NextResponse.json({ error: "gated" }, gates.softwareFeature),
          }
        : { userId: "creator-1", error: null },
  };
});
vi.mock("@/lib/admin/impersonation", async () => {
  const { NextResponse } = await import("next/server");
  return {
    guardAdminImpersonation: async () =>
      gates.impersonating
        ? NextResponse.json({ error: "impersonating" }, { status: 403 })
        : null,
  };
});
vi.mock("@/lib/posts/reference-video", () => ({
  linkReferenceVideo: (...a: unknown[]) => linkMock(...(a as [])),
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
    connectedAccount: { count: vi.fn(async () => gates.linkedAccounts) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO", brandId: null })) },
    video: { findMany: vi.fn(async () => []) },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `row-${++store.seq}`, ...data };
        store.rows.push(row);
        return row;
      }),
    },
    batchOperation: batchOps.current,
  };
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
const { createAskProposal } = await import("@/lib/inspiration/ask-proposal");

function confirmReq(body: Record<string, unknown>) {
  return new NextRequest("https://t/api/posts/batch-plan", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Three proposed videos, refs minted BY THE STORE as `${proposalId}:${i}`. */
async function proposeThree(): Promise<{ proposalId: string; refs: string[] }> {
  const created = await createAskProposal({
    userId: "creator-1",
    items: [0, 1, 2].map((i) => ({
      source: "TREND_VIDEO" as const,
      videoId: `trend-${i}`,
      handle: `@c${i}`,
      thumbnailUrl: null,
      postedAt: null,
      hasScript: true,
    })),
  });
  if (!created.ok) throw new Error("proposal not stored");
  return {
    proposalId: created.proposalId,
    refs: [0, 1, 2].map((i) => `${created.proposalId}:${i}`),
  };
}

beforeEach(() => {
  store.rows.length = 0;
  store.seq = 0;
  kv.clear();
  batchOps.current.clear();
  gates.softwareFeature = null;
  gates.impersonating = false;
  gates.remainingToday = 100;
  gates.linkedAccounts = 1;
  linkMock.mockClear();
  linkMock.mockResolvedValue({ id: "post" } as never);
});

// ═══════════════════════════════════════════════════════════════════════════
// ① A SECOND CONFIRM MINTS NOTHING
// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ confirming twice plans the rows ONCE", () => {
  it("the identical second confirm creates nothing and replays the summary", async () => {
    const { proposalId } = await proposeThree();

    const first = await route.POST(confirmReq({ proposalId }));
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.createdPostIds).toEqual(["row-1", "row-2", "row-3"]);
    expect(store.rows).toHaveLength(3);

    const second = await route.POST(confirmReq({ proposalId }));
    const secondBody = await second.json();

    expect(second.status).toBe(200);
    expect(secondBody.applied).toBe(true);
    // The SAME ids, from the recording — not a fresh plan that happened to match.
    expect(secondBody.createdPostIds).toEqual(["row-1", "row-2", "row-3"]);
    expect(store.rows).toHaveLength(3);
  });

  /**
   * ⛳ THE DEFECT THIS FILE WAS WRITTEN FOR. A ref excluded on the first click
   * has NO `(userId, flow, batchRunId, ref)` record, so the per-item identity
   * cannot answer for it. Only the proposal-level `"applied"` replay can.
   */
  it("a second confirm with a SHORTER exclude list mints no previously-excluded row", async () => {
    const { proposalId, refs } = await proposeThree();

    await route.POST(confirmReq({ proposalId, exclude: [refs[2]] }));
    expect(store.rows).toHaveLength(2);

    // The creator (or a retry, or a second tab) clicks again without the tick.
    const second = await route.POST(confirmReq({ proposalId }));
    const body = await second.json();

    expect(store.rows).toHaveLength(2);
    expect(body.createdPostIds).toEqual(["row-1", "row-2"]);
    expect(body.skippedRefs).toEqual([refs[2]]);
  });

  it("two CONCURRENT confirms are one apply — the loser plans nothing", async () => {
    const { proposalId } = await proposeThree();

    const [a, b] = await Promise.all([
      route.POST(confirmReq({ proposalId })),
      route.POST(confirmReq({ proposalId })),
    ]);

    expect(store.rows).toHaveLength(3);
    // One winner (200), one loser — either the in-flight 409 or the replayed
    // summary, never a second set of rows.
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([200, 409]).toContain(statuses[1]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ② AN EXPIRED PROPOSAL PLANS NOTHING
// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ a stale confirm is refused, never partially applied", () => {
  it("410 with a plain sentence, and not one row", async () => {
    const { proposalId } = await proposeThree();
    kv.clear(); // the TTL elapsed (or Redis lost it, or it was never ours)

    const res = await route.POST(confirmReq({ proposalId }));
    const body = await res.json();

    expect(res.status).toBe(410);
    expect(body.error).toMatch(/expired/i);
    // A plain sentence: no code, no id, nothing that says WHICH failure it was.
    expect(body.code).toBeUndefined();
    expect(store.rows).toHaveLength(0);
    expect(linkMock).not.toHaveBeenCalled();
  });

  it("a proposal belonging to ANOTHER user reads exactly like an expired one", async () => {
    const other = await createAskProposal({
      userId: "creator-2",
      items: [
        {
          source: "TREND_VIDEO" as const,
          videoId: "trend-x",
          handle: "@x",
          thumbnailUrl: null,
          postedAt: null,
          hasScript: false,
        },
      ],
    });
    if (!other.ok) throw new Error("proposal not stored");

    const res = await route.POST(confirmReq({ proposalId: other.proposalId }));

    expect(res.status).toBe(410);
    expect(store.rows).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE REST OF THE CONTRACT
// ═══════════════════════════════════════════════════════════════════════════

describe("`exclude` may only SHRINK the set", () => {
  it("a ref the store never minted is a 400 and plans nothing", async () => {
    const { proposalId } = await proposeThree();

    const res = await route.POST(
      confirmReq({ proposalId, exclude: ["not-a-ref-from-this-proposal"] }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("UNKNOWN_PROPOSAL_REF");
    expect(store.rows).toHaveLength(0);
    // ⛳ AND THE PROPOSAL IS NOT SPENT — a client mistake must not burn it.
    const retry = await route.POST(confirmReq({ proposalId }));
    expect(retry.status).toBe(200);
    expect(store.rows).toHaveLength(3);
  });

  it("excluding everything is refused rather than confirmed as an empty apply", async () => {
    const { proposalId, refs } = await proposeThree();

    const res = await route.POST(confirmReq({ proposalId, exclude: refs }));

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("EMPTY_CONFIRM");
    expect(store.rows).toHaveLength(0);
  });
});

describe("re-authorised at CLICK time, not at proposal time", () => {
  it("a plan that lapsed since the proposal was made refuses the confirm", async () => {
    const { proposalId } = await proposeThree();
    gates.softwareFeature = { status: 403 };

    const res = await route.POST(confirmReq({ proposalId }));

    expect(res.status).toBe(403);
    expect(store.rows).toHaveLength(0);
    // Not spent either — re-subscribing inside the hour must still work.
    gates.softwareFeature = null;
    expect((await route.POST(confirmReq({ proposalId }))).status).toBe(200);
  });

  /**
   * ⛳ THE UNTESTED AUTHORISATION PATH. Campaign ownership on the confirm
   * branch is inherited from the shared body — `expandProposalItems` stamps
   * `campaignId: proposal.campaignId` and the loop then re-runs the same
   * `findFirst({ id, userId, archivedAt: null })` the manual batch uses. Every
   * proposal in this file until now carried a NULL campaign, so that check
   * never executed here and the inheritance was assumed rather than proven.
   *
   * It matters because the deal is chosen by the AGENT, up to an hour earlier,
   * from a name the model wrote. The worker matches that name against the
   * caller's own deals before storing it — but the door must not depend on
   * that having been done, and must refuse the WHOLE confirm rather than
   * planning the rows unattached.
   */
  it("a proposal naming a campaign the caller does not own is refused whole", async () => {
    const created = await createAskProposal({
      userId: "creator-1",
      campaignId: "camp-not-mine",
      items: [
        {
          source: "TREND_VIDEO" as const,
          videoId: "trend-0",
          handle: "@c0",
          thumbnailUrl: null,
          postedAt: null,
          hasScript: true,
        },
      ],
    });
    if (!created.ok) throw new Error("proposal not stored");

    // The ownership read answers "no such campaign of yours" — the default
    // stub for every campaign id in this file.
    const res = await route.POST(confirmReq({ proposalId: created.proposalId }));

    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/campaign not found|archived/i);
    // Not one row, and no reference link attempted.
    expect(store.rows).toHaveLength(0);
    expect(linkMock).not.toHaveBeenCalled();
  });

  it("an admin logged in AS the creator cannot press their confirm button", async () => {
    const { proposalId } = await proposeThree();
    gates.impersonating = true;

    const res = await route.POST(confirmReq({ proposalId }));

    expect(res.status).toBe(403);
    expect(store.rows).toHaveLength(0);
  });

  it("the linked-accounts gate still refuses every item", async () => {
    const { proposalId } = await proposeThree();
    gates.linkedAccounts = 0;

    const body = await (await route.POST(confirmReq({ proposalId }))).json();

    expect(store.rows).toHaveLength(0);
    expect(body.createdPostIds).toEqual([]);
    expect(body.outcomes.every((o: any) => o.code === "REFUSED")).toBe(true);
  });
});

describe("the reference video is attached AFTER the row commits", () => {
  it("each planned row is linked to its source row, by id and corpus", async () => {
    const { proposalId } = await proposeThree();

    await route.POST(confirmReq({ proposalId }));

    expect(linkMock).toHaveBeenCalledTimes(3);
    expect(linkMock).toHaveBeenNthCalledWith(
      1,
      "row-1",
      "TREND_VIDEO",
      "trend-0",
      "creator-1",
    );
  });

  it("a link that FAILS leaves the row planned and NOT retryable", async () => {
    const { proposalId } = await proposeThree();
    linkMock.mockRejectedValueOnce(new Error("source row vanished"));

    const body = await (await route.POST(confirmReq({ proposalId }))).json();

    // The row is committed — re-running it would mint a second one.
    expect(store.rows).toHaveLength(3);
    expect(body.createdPostIds).toHaveLength(3);
    expect(body.outcomes[0]).toMatchObject({ status: "planned", postId: "row-1" });
    expect(body.outcomes[0].referenceFailure).toEqual(expect.any(String));
    expect(body.retryable).toEqual([]);
  });
});

/**
 * ⚠️ THE FINDING, PINNED. `countPostsCreatedToday` counts only rows whose
 * `videoId` is not null, and an inspiration video is not a `Video` — so these
 * rows are invisible to `postsPerDay` and the day cap CANNOT bound this door.
 * `MAX_ASK_PROPOSAL_ROWS` is the only volume bound on the agent path.
 *
 * This test asserts the behaviour that follows, so that anyone who later adds a
 * cap here has to come and change it deliberately.
 */
describe("⚠️ the day cap does not bound the agent path", () => {
  it("a creator with ZERO daily allowance left still plans the whole proposal", async () => {
    const { proposalId } = await proposeThree();
    gates.remainingToday = 0;

    const body = await (await route.POST(confirmReq({ proposalId }))).json();

    expect(store.rows).toHaveLength(3);
    expect(body.createdPostIds).toHaveLength(3);
    expect(body.outcomes.some((o: any) => o.code === "DAY_CAP_REACHED")).toBe(false);
  });
});

describe("the plain batch path is untouched", () => {
  it("a body with no proposalId never reads the store and never re-gates", async () => {
    gates.softwareFeature = { status: 403 }; // would refuse a confirm outright
    const res = await route.POST(
      confirmReq({
        items: [
          { ref: "r1", scheduledAt: new Date(Date.now() + 3_600_000).toISOString() },
        ],
      }),
    );

    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(1);
  });
});
