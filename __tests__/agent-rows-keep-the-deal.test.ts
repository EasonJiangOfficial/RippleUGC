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
  /**
   * ⚠️ 2026-08-31 — THE PROPOSAL READ DOOR MOVED GUARD, so this mock grew a
   * second entry rather than swapping one. This comment used to read *"the
   * proposal read door is gated on the SOFTWARE-feature predicate, not
   * `requireMaxUser` — the research agent is a LITE feature"*, and that stopped
   * being true when the owner ruled *"Allow the new pro plan to have the
   * inspiration page but don't allow them to have the ripple agent"* (commit
   * a2355efb3): `GET /api/inspiration/ask/proposal/[id]` now calls
   * `requireResearchAgentUser` (MAX / ADMIN / active trial), and LITE moved
   * with PRO.
   *
   * BOTH entries are needed and neither is redundant — this suite spans two
   * doors with two different gates:
   *   · the proposal READ door  → `requireResearchAgentUser`
   *   · `POST /api/posts/batch-plan` (the WRITE door) → `requireSoftwareFeatureUser`
   * The tier boundary itself is not what this file pins; both are admitted so
   * the end-to-end deal-id property is what fails when it breaks.
   */
  requireResearchAgentUser: vi.fn(async () => ({ userId: OWNER, error: null })),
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
  /**
   * ⚠️ ADDED WITH THE RESTORED ROUTE (V2 catch-up, 2026-08-26). The trial gate
   * (owner ruling, commit 47137870d) runs on every batch-plan request and this
   * mock omitted its reader, so vitest threw on the missing export and the
   * route 500'd before it reached the campaign this file is about.
   *
   * `limit: Infinity` is the NOT-ON-TRIAL shape `remainingTrialPosts` really
   * returns for a funded creator (lib/plan.ts:456), so the gate short-circuits
   * exactly as it does in production rather than being stubbed away. Same
   * stance as `remainingPostsToday` above: the cap is not the property here.
   * The trial gate's own behaviour is owned by its own suites.
   */
  remainingTrialPosts: vi.fn(async () => ({
    limit: Infinity,
    used: 0,
    remaining: Infinity,
  })),
  trialPostBudgetSpentReason: vi.fn(() => "trial spent"),
  trialPostBudgetExtraReason: vi.fn(() => "trial short"),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: vi.fn(() => "MAX"),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: vi.fn(async () => null),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));

/**
 * ⚠️ THE FIXTURE WAS RESHAPED FOR THE RESTORED ROUTE (V2 catch-up, 2026-08-26),
 * AND NOTHING THIS FILE ASSERTS MOVED.
 *
 * The three end-to-end cases below started 500ing on
 * `Cannot read properties of undefined (reading 'count')` — thrown inside
 * `hasLinkedAccountCampaign`, before the write door ever looked at a campaign.
 * That is a MISSING STUB, not a contract change: the mock below is the whole of
 * Prisma for this suite, so any model the route touches and this object omits
 * is `undefined`.
 *
 * Three shapes had to follow the restored V2 route:
 *
 *   1. `connectedAccount.count` — the linked-account creation gate
 *      (lib/posts/require-linked-account-campaign.ts) runs on every creation
 *      route. Never stubbed here at all; a fresh omission, not a drift.
 *   2. `batchOperation.create` — V2 records the durable identity through
 *      `recordBatchOperation(tx, …)` as its OWN insert. The production re-port
 *      wrote it as a nested `batchOperations: { create }` relation off the post,
 *      which is what the old `data.batchOperations.create` read expected.
 *   3. `$transaction` takes a CALLBACK, not an array of thunks. V2 opens one
 *      transaction PER ITEM (`$transaction(async (tx) => …)`) so item 13 failing
 *      leaves items 1-12 committed; the array form was the batched production
 *      shape. Both are accepted below, so this fixture cannot silently rot again
 *      if the route's transaction shape is revisited.
 *
 * `store.claims` is still recorded, from whichever of the two paths writes it,
 * because a future case may want to assert the durable identity.
 */
type Queued = () => { id: string };

const makeRow = (data: Record<string, unknown>) => {
  const id = `post-${++store.seq}`;
  store.posts.push({ id, ...data });
  // The production re-port's nested-relation form, kept so either shape records.
  const nested = (data.batchOperations as { create?: Record<string, string> } | undefined)
    ?.create;
  if (nested) {
    store.claims.push({
      ...(nested as unknown as (typeof store.claims)[number]),
      postId: id,
    });
  }
  return { id };
};

const prismaMock: Record<string, never> | Record<string, unknown> = {
  campaign: {
    // The propose tool's owner-scoped name lookup.
    findMany: vi.fn(async () => [DEAL]),
    // The write door's ownership re-check.
    findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
      where.id === DEAL.id
        ? { id: DEAL.id, userId: OWNER, brandId: null }
        : null,
    ),
    findUnique: vi.fn(async () => null),
  },
  // The creation gate: this creator HAS a linked account on a live campaign, so
  // the route proceeds to the thing this file is actually about.
  connectedAccount: { count: vi.fn(async () => 1) },
  // ⛳ ADDED 2026-08-31 with the route's lapsed-trial refusal, which reads the
  // user row on EVERY batch (it used to be read only when a row was marked
  // premium or sent to the editors). A PAID creator: `stripeSubscriptionId`
  // short-circuits `needsTrialDecision` before the clock is consulted, so this
  // file keeps testing deal resolution and not the trial.
  user: {
    findUnique: vi.fn(async () => ({
      id: OWNER,
      plan: "PRO",
      trialEndsAt: null,
      trialDecisionMade: false,
      stripeSubscriptionId: "sub_test",
      scheduledPosts: [],
    })),
  },
  trendVideo: { findMany: vi.fn(async () => []) },
  publicCreatorVideo: { findMany: vi.fn(async () => []) },
  video: { findMany: vi.fn(async () => []) },
  batchOperation: {
    findMany: vi.fn(async () => []),
    findUnique: vi.fn(async () => null),
    create: vi.fn(async ({ data }: { data: Record<string, string> }) => {
      store.claims.push(data as unknown as (typeof store.claims)[number]);
      return data;
    }),
  },
  scheduledPost: {
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) =>
      makeRow(data),
    ),
  },
  $transaction: vi.fn(
    async (arg: Queued[] | ((tx: unknown) => Promise<unknown>)) =>
      typeof arg === "function"
        ? await arg(prismaMock)
        : arg.map((run) => run()),
  ),
};

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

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
  /**
   * ⚠️ WAS `201` (V2 catch-up, 2026-08-26). The batch-plan contract was
   * reconciled onto V2's 200-family success codes across ~60 tests; the
   * production re-port's 201 is the shape that lost. The PROPERTY this line
   * carries is unchanged and is the reason it is here at all: the confirm door
   * must SUCCEED, so that the campaignId assertions below are read off rows
   * that really committed rather than passing vacuously on an empty store.
   */
  expect(res.status).toBe(200);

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
