/**
 * THE AGENT'S ROWS KEEP THE DEAL THE ASK NAMED — ACROSS THE CONFIRM BOUNDARY.
 *
 * Owner report, TWICE: *"again it didnt assign the vids to phrasly when I added
 * them to post planner"*. The agent's own answer named the Phrasly deal; the
 * seven rows landed with none.
 *
 * ⚠️ WHY THIS TEST SPANS THREE MODULES INSTEAD OF ONE.
 *
 * #1442 fixed the ask → propose seam and shipped a test that exercised
 * `executeProposeTool` ALONE. The bug survived it, because the value did not
 * die inside the propose tool's default — it died in the tool's OVERRIDE, and
 * a propose-only test that asserts "the default is used when the argument is
 * omitted" never sends the argument at all.
 *
 * So the property pinned here is the END-TO-END one, and nothing less is
 * sufficient: what the creator sees on the confirmed `ScheduledPost` row.
 * The chain runs for real —
 *
 *   executeProposeTool  (worker/inspiration-ask.ts)
 *     → the stored proposal        (lib/inspiration/ask-proposal.ts, real code,
 *                                   over an in-memory Redis)
 *     → GET  /api/inspiration/ask/proposal/[id]   (the card's read door)
 *     → the body the card builds   (components/inspiration/AskProposalCard.tsx)
 *     → POST /api/posts/batch-plan (the write door)
 *     → the created row's `campaignId`
 *
 * — with only the session, the plan gate and Prisma stubbed. A future change
 * that drops the deal at ANY of those hops fails here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const OWNER = "u1";
/** The creator's own deal, exactly as `matchAskCampaign` resolved its name. */
const DEAL = { id: "camp-phrasly", name: "Phrasly" };

const store = vi.hoisted(() => ({
  seq: 0,
  /** Every `ScheduledPost` the write door committed. */
  posts: [] as Array<Record<string, unknown>>,
  claims: [] as Array<{
    userId: string;
    flow: string;
    batchRunId: string;
    ref: string;
    postId: string;
  }>,
  /** The in-memory stand-in for Redis, keyed exactly as the real store keys. */
  redis: new Map<string, string>(),
}));

// ── Redis: real proposal serialisation, in a Map ────────────────────────────
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  sharedRedis: () => ({
    set: async (k: string, v: string) => {
      store.redis.set(k, v);
      return "OK";
    },
    get: async (k: string) => store.redis.get(k) ?? null,
    del: async (k: string) => (store.redis.delete(k) ? 1 : 0),
  }),
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: OWNER, error: null })),
}));
vi.mock("@/lib/plan", () => ({
  requireMaxUser: vi.fn(async () => ({ userId: OWNER, error: null })),
  // The proposal read door is gated on the SOFTWARE-feature predicate, not
  // `requireMaxUser` — the research agent is a LITE feature.
  requireSoftwareFeatureUser: vi.fn(async () => ({ userId: OWNER, error: null })),
  // Production turned the daily allowance into an object read through
  // `batchGateRemaining`; `null` here means "no cap", which is what this test
  // wants — the cap is not the property under test.
  remainingPostsToday: vi.fn(async () => ({
    limit: Infinity,
    usedToday: 0,
    remaining: Infinity,
  })),
  batchGateRemaining: vi.fn(() => null),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: vi.fn(async () => null),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));

type Queued = () => { id: string };

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      // The propose tool's owner-scoped name lookup.
      findMany: vi.fn(async () => [DEAL]),
      // The write door's ownership re-check.
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === DEAL.id
          ? { id: DEAL.id, userId: OWNER, brandId: null }
          : null,
      ),
    },
    trendVideo: { findMany: vi.fn(async () => []) },
    publicCreatorVideo: { findMany: vi.fn(async () => []) },
    batchOperation: {
      findMany: vi.fn(async () => []),
    },
    scheduledPost: {
      create: vi.fn(
        ({ data }: { data: Record<string, unknown> }): Queued =>
          () => {
            const claim = (
              data.batchOperations as { create: Record<string, string> }
            ).create;
            const id = `post-${++store.seq}`;
            store.posts.push({ id, ...data });
            store.claims.push({
              ...(claim as unknown as (typeof store.claims)[number]),
              postId: id,
            });
            return { id };
          },
      ),
    },
    $transaction: vi.fn(async (queued: Queued[]) => queued.map((run) => run())),
  },
}));

const { executeProposeTool } = await import("@/worker/inspiration-ask");
const { GET: readProposal } = await import(
  "@/app/api/inspiration/ask/proposal/[id]/route"
);
const { POST: batchPlan } = await import("@/app/api/posts/batch-plan/route");

/** Two cited videos, the shape retrieval hands the propose tool. */
const citations = [
  {
    kind: "video",
    index: 1,
    source: "TREND_VIDEO",
    trendVideoId: "tv-1",
    creatorHandle: "a",
    thumbnailUrl: null,
    postUrl: null,
  },
  {
    kind: "video",
    index: 2,
    source: "TREND_VIDEO",
    trendVideoId: "tv-2",
    creatorHandle: "b",
    thumbnailUrl: null,
    postUrl: null,
  },
];

/**
 * The WHOLE chain, driven exactly as production drives it.
 *
 * @param modelArgs the raw JSON the model emitted for `propose_planner_rows`.
 * @returns the `campaignId` on every committed row.
 */
async function planThroughConfirm(
  modelArgs: Record<string, unknown>,
): Promise<{ storedCampaignId: unknown; rowCampaignIds: unknown[] }> {
  // 1. propose — `campaignName` is the deal the ROUTE resolved from the question.
  const proposed = await executeProposeTool(JSON.stringify(modelArgs), {
    userId: OWNER,
    citations: citations as never,
    links: [],
    plannerRows: [],
    campaignName: DEAL.name,
  } as never);
  if (!proposed.ok) throw new Error(`propose refused: ${proposed.detail}`);

  // 2. the card's read door — what the browser actually receives.
  const cardRes = await readProposal(new Request("http://x"), {
    params: Promise.resolve({ id: proposed.proposalId }),
  });
  const card = (await cardRes.json()) as {
    batchRunId: string;
    campaignId: string | null;
    items: Array<{ ref: string; scheduledAt: string }>;
  };

  // 3. the confirm press — byte for byte the body AskProposalCard builds.
  const res = await batchPlan(
    new NextRequest("http://localhost/api/posts/batch-plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batchRunId: card.batchRunId,
        ...(card.campaignId ? { campaignId: card.campaignId } : {}),
        items: card.items.map((i) => ({
          ref: i.ref,
          scheduledAt: i.scheduledAt,
        })),
      }),
    }),
  );
  expect(res.status).toBe(201);

  // 4. the rows, read back.
  return {
    storedCampaignId: card.campaignId,
    rowCampaignIds: store.posts.map((p) => p.campaignId),
  };
}

beforeEach(() => {
  store.seq = 0;
  store.posts = [];
  store.claims = [];
  store.redis.clear();
});

describe("an ask that names a deal plans rows ON that deal", () => {
  it("keeps it when the model omits `campaignName` (the #1442 case)", async () => {
    const out = await planThroughConfirm({ refs: [1, 2] });
    expect(out.storedCampaignId).toBe(DEAL.id);
    expect(out.rowCampaignIds).toEqual([DEAL.id, DEAL.id]);
  });

  it("keeps it when the model echoes the name back exactly", async () => {
    const out = await planThroughConfirm({
      refs: [1, 2],
      campaignName: "Phrasly",
    });
    expect(out.rowCampaignIds).toEqual([DEAL.id, DEAL.id]);
  });

  /**
   * ⛳ THE OWNER'S BUG, AND THE ONE #1442 COULD NOT SEE.
   *
   * The model did not omit its optional argument — it sent its own wording.
   * "Phrasly campaign" matches no deal the creator owns, and a failed override
   * used to take the server-resolved deal down with it.
   */
  it("keeps it when the model sends its OWN wording, which matches nothing", async () => {
    const out = await planThroughConfirm({
      refs: [1, 2],
      campaignName: "Phrasly campaign",
    });
    expect(out.storedCampaignId).toBe(DEAL.id);
    expect(out.rowCampaignIds).toEqual([DEAL.id, DEAL.id]);
  });
});

describe("it never invents a deal", () => {
  /**
   * The fallback can only recover a deal the QUESTION named. An ask that named
   * none still plans rows with none — a guess here would publish a video to the
   * wrong accounts, which is worse than no deal at all.
   */
  it("plans no deal when the ask named none and the model invents one", async () => {
    const proposed = await executeProposeTool(
      JSON.stringify({ refs: [1], campaignName: "Some Other Brand" }),
      {
        userId: OWNER,
        citations: citations as never,
        links: [],
        plannerRows: [],
        campaignName: null,
      } as never,
    );
    if (!proposed.ok) throw new Error("propose refused");
    expect(proposed.campaignMatched).toBe(false);
    expect(proposed.campaignName).toBe(null);

    const cardRes = await readProposal(new Request("http://x"), {
      params: Promise.resolve({ id: proposed.proposalId }),
    });
    expect(((await cardRes.json()) as { campaignId: unknown }).campaignId).toBe(
      null,
    );
  });

  it("still plans no deal when the ask named none and the model omits one", async () => {
    const proposed = await executeProposeTool(JSON.stringify({ refs: [1] }), {
      userId: OWNER,
      citations: citations as never,
      links: [],
      plannerRows: [],
      campaignName: null,
    } as never);
    if (!proposed.ok) throw new Error("propose refused");
    expect(proposed.campaignMatched).toBe(false);
  });
});
