/**
 * THE DEAL SURVIVES FROM THE ASK TO `ScheduledPost.campaignId` — END TO END,
 * ACROSS THE CONFIRM BOUNDARY.
 *
 * ═══ WHY THIS SUITE EXISTS, AND WHY IT SPANS FOUR MODULES ══════════════════
 * The same defect was reported THREE times. Twice it was fixed inside the
 * worker's propose seam (#1442 gave the tool `ctx.campaignName` as a default,
 * #1449 made a model-supplied name that matched nothing fall back to it), and
 * twice the rows still landed under "uncategorized". Both fixes were proved by
 * unit tests that stopped at `createAskProposal`'s arguments — which is exactly
 * the reach that let the bug survive, because nothing pinned the hops AFTER
 * the proposal was minted, and nothing pinned the hop BEFORE it (the route
 * deciding whether a deal was resolved at all).
 *
 * So this suite runs the real chain and asserts on the LAST hop, the only one
 * the creator can see:
 *
 *   executeProposeTool  (real, worker/inspiration-ask.ts)
 *     → createAskProposal / readAskProposal  (real, in-memory Redis)
 *       → GET /api/inspiration/ask/proposal/[id]  (real route)
 *         → the payload AskProposalCard posts back, verbatim
 *           → POST /api/posts/batch-plan  (real route)
 *             → ScheduledPost.campaignId
 *
 * ⚠️ A TEST THAT STOPS AT THE PROPOSAL IS NOT THIS TEST. If you are tempted to
 * assert on `createAskProposal`'s arguments instead, read the paragraph above:
 * that is the assertion that passed while production was broken.
 *
 * ═══ THE TWO PATHS, BOTH OF THEM ═══════════════════════════════════════════
 * The "deep research" ask (the ordinary retrieval ask — that phrase is the
 * WAIT BUBBLE's copy, components/inspiration/ask-shared.tsx, not a separate
 * engine) and the LINK-ONLY ask reach the same propose seam through different
 * route branches. The link-only branch skipped campaign resolution entirely,
 * so `ctx.campaignName` was undefined there and #1449's fallback had nothing
 * to fall back to. Both branches are pinned here.
 *
 * And the negative: an ask naming no deal must still land no deal.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── The worker module's ambient wiring (it constructs a BullMQ Worker and
//     registers cron on import). Copied from worker/__tests__/ask-propose-tool
//     because importing the module is the only way to get the REAL tool.
vi.mock("@/lib/feature-flags", () => ({
  INSPIRATION_ASK_DISABLED: false,
  PLANNER_OPTIMISTIC_DRAFTS: true,
}));
vi.mock("bullmq", () => ({
  Worker: class {
    constructor() {}
    on() {
      return this;
    }
  },
  Queue: class {
    add = vi.fn();
  },
}));
vi.mock("node-cron", () => {
  const m = { schedule: vi.fn(() => ({ stop: vi.fn() })) };
  return { default: m, ...m };
});
vi.mock("@/lib/cron-lock", () => ({
  withCronLock: vi.fn(async () => ({ ran: false })),
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
  getRedisConnection: () => ({}),
}));
vi.mock("@/lib/alerts/wrappers", () => ({
  withWorkerAlerts: (_cfg: unknown, fn: unknown) => fn,
  attachWorkerEventAlerts: vi.fn(),
}));
vi.mock("@/lib/alerts/registry", () => ({
  ALERT_SOURCES: { INSPIRATION_ASK: "worker/inspiration-ask" },
  ALERT_CODES: { PROVIDER_RATE_LIMITED: "PROVIDER_RATE_LIMITED" },
}));

// ─── The creator's world. ONE prisma double for every hop, so the deals the
//     propose tool resolves against and the deals the write door re-verifies
//     are the SAME rows — a divergence there would fake a pass.
const OWNER = "creator-1";
const DEALS = [
  { id: "deal-phrasly", name: "Phrasly", userId: OWNER, brandId: null },
  { id: "deal-launch", name: "Launchpoint", userId: OWNER, brandId: null },
];

const prismaMock = vi.hoisted(() => ({
  campaign: { findMany: vi.fn(), findFirst: vi.fn() },
  trendVideo: { findMany: vi.fn(async () => []) },
  publicCreatorVideo: { findMany: vi.fn(async () => []) },
  scheduledPost: { create: vi.fn(), findMany: vi.fn(async () => []) },
  niche: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
  trendAskQuery: {
    create: vi.fn(async () => ({ id: "ask-1", status: "pending" })),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  /**
   * ⛳ THE DURABLE IDEMPOTENCY RECORD — `findUnique`, NOT ONLY `findMany`.
   *
   * `findBatchOperation` (lib/idempotency/batch-operation-record.ts:126) reads
   * ONE row per item by its `(userId, flow, batchRunId, ref)` unique key. With
   * only `findMany` on the delegate the call threw `is not a function`
   * SYNCHRONOUSLY, so the helper's own `.catch` (which exists to degrade a read
   * failure to the Redis lease) never ran, and every case in this file came
   * back 500 instead of exercising the deal hop it exists to pin.
   *
   * `null` = "no previous attempt", which is what every case here assumes.
   */
  batchOperation: {
    findMany: vi.fn(async () => []),
    findUnique: vi.fn(async () => null),
    create: vi.fn(async () => ({})),
    update: vi.fn(async () => ({})),
  },
  /**
   * ⛳ THE ACCOUNTS GATE READS THIS DELEGATE, SO THE FIXTURE MUST HAVE ONE.
   *
   * `hasLinkedAccountCampaign` (lib/posts/require-linked-account-campaign.ts)
   * counts live `ConnectedAccount` rows bound to a non-archived campaign, and
   * the write door calls it once per request. With no delegate at all the
   * count threw and EVERY case in this file came back 500 instead of
   * exercising the deal hop it exists to pin. One is enough — this creator has
   * a linked account, which is the state every case here assumes.
   */
  connectedAccount: { count: vi.fn(async () => 1) },
  /**
   * The ask door reads the caller's entitlement row to decide FULL AGENT vs the
   * LITE answer (`isProTierFeatureEligible`, app/api/inspiration/ask/route.ts).
   * A REAL PAYING MAX subscriber: a live `stripeSubscriptionId` is what makes
   * `isTrialFunded` false, and a trial-funded row would be refused the full
   * agent and quietly send this file down the wrong branch. The deal is this
   * file's subject; the tier only has to stay out of the way.
   */
  user: {
    findUnique: vi.fn(async () => ({
      plan: "MAX",
      stripeSubscriptionId: "sub_live_1",
      trialEndsAt: null,
      trialDecisionMade: true,
    })),
  },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const enqueued = vi.hoisted(() => ({ jobs: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: {
    add: vi.fn(async (_name: string, data: Record<string, unknown>) => {
      enqueued.jobs.push(data);
    }),
    getJob: vi.fn(async () => undefined),
    defaultJobOptions: { attempts: 2 },
  },
}));

/**
 * ⛳ THE ONE STAND-IN, AND IT STANDS IN FOR EXACTLY ONE LINE.
 *
 * `retrieveAskContext` embeds the question and runs pgvector, neither of which
 * belongs in a unit suite. What it is mocked to do with `campaignName` is what
 * the real function does with it, verbatim — `campaignName: filters.campaignName
 * ?? null` at both of its two returns (lib/inspiration/ask.ts). Nothing else
 * about the deal passes through it.
 *
 * The LINK-ONLY branch never calls it at all, which is the whole reason that
 * branch could drop the deal — so the mock cannot paper over the defect.
 */
vi.mock("@/lib/inspiration/ask", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/inspiration/ask")>(
      "@/lib/inspiration/ask",
    );
  return {
    ...actual,
    retrieveAskContext: vi.fn(
      async (
        _q: string,
        filters: { campaignName?: string | null } = {},
      ) => {
        // ⛳ SEVEN CITATIONS FROM MIXED RUNGS — the owner's fourth report,
        // verbatim: rows 1-2 came off the DEAL rung and rows 3-7 off the
        // NICHE rungs (#1457's ladder). The rung a video came from must not
        // decide which deal its row is planned under; the whole batch carries
        // the deal the creator named. Reproducing the mix here is what stops
        // a future fix from being proved by a single-rung answer.
        const citations = [
          videoCitation(1, "Phrasly deal \u00b7 the last 90 days"),
          videoCitation(2, "Phrasly deal \u00b7 the last 90 days"),
          videoCitation(3, "Gambling, Study, Ai tool niche \u00b7 this week"),
          videoCitation(4, "Gambling, Study, Ai tool niche \u00b7 this week"),
          videoCitation(5, "Gambling, Study, Ai tool niche \u00b7 this week"),
          videoCitation(6, "Gambling, Study, Ai tool niche \u00b7 the last 14 days"),
          videoCitation(7, "Gambling, Study, Ai tool niche \u00b7 the last 14 days"),
        ];
        const blocks = citations.map((_c, i) => `[${i + 1}] a video`);
        return {
          citations,
          videoBlocks: blocks,
          contextBlocks: blocks,
          widened: false,
          campaignName: filters.campaignName ?? null,
        };
      },
    ),
  };
});

// ─── Redis: an in-memory map, so `createAskProposal` and `readAskProposal` are
//     the REAL functions writing and reading the REAL blob shape.
const redisStore = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/rate-limit", () => ({
  sharedRedis: () => ({
    set: async (k: string, v: string) => {
      redisStore.set(k, v);
      return "OK";
    },
    get: async (k: string) => redisStore.get(k) ?? null,
    del: async (k: string) => (redisStore.delete(k) ? 1 : 0),
  }),
  checkRateLimit: async () => ({ allowed: true }),
}));

/**
 * PARTIAL, not a replacement. Two things changed under this file:
 *
 *   · The ask surface reaches `requireSoftwareFeatureUser`, which a whole-module
 *     factory does not carry, so every case died on a missing export rather
 *     than on anything to do with the deal.
 *   · `remainingPostsToday` answers a `DailyPostAllowance` now, not the scalar
 *     production returned. `null` is not that shape, and the route reads
 *     `.remaining` off it through `batchGateRemaining`.
 *
 * Spreading the real module keeps every other plan rule authentic; only the two
 * session/quota seams this file has to hold still are pinned. Uncapped is
 * expressed as `Infinity`, which is what `batchGateRemaining` turns into the
 * gate's `null` — writing `null` here would be main's old vocabulary.
 */
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  requireMaxUser: async () => ({ userId: OWNER, error: null }),
  requireSoftwareFeatureUser: async () => ({ userId: OWNER, error: null }),
  remainingPostsToday: async () => ({
    limit: Infinity,
    usedToday: 0,
    remaining: Infinity,
  }),
}));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: OWNER, error: null }),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));

import { executeProposeTool } from "@/worker/inspiration-ask";
import { POST as startAsk } from "@/app/api/inspiration/ask/route";
import { GET as readProposal } from "@/app/api/inspiration/ask/proposal/[id]/route";
import { POST as batchPlan } from "@/app/api/posts/batch-plan/route";
import { NextRequest } from "next/server";

type Citation = Record<string, unknown>;

// Hoisted: the `@/lib/inspiration/ask` factory above closes over it.
const videoCitation = vi.hoisted(
  () =>
    (index: number, rungLabel: string | null = null): Record<string, unknown> => ({
  kind: "video",
  index,
  rungLabel,
  trendVideoId: `v${index}`,
  postUrl: `https://tiktok.com/${index}`,
  platform: "TIKTOK",
  creatorHandle: `creator${index}`,
  hook: null,
  format: null,
  thumbnailUrl: null,
  viewCount: 1,
  likeCount: 1,
  source: "TREND_VIDEO",
    }),
);

const linkItem = (n: number) => ({
  id: `link-${n}`,
  source: "TREND_VIDEO" as const,
  creatorHandle: `pasted${n}`,
  thumbUrl: null,
  postUrl: `https://www.instagram.com/reel/abc${n}/`,
  transcript: "",
});

beforeEach(() => {
  redisStore.clear();
  vi.clearAllMocks();
  prismaMock.campaign.findMany.mockImplementation(async () =>
    DEALS.map((d) => ({ id: d.id, name: d.name, masterCampaignId: null })),
  );
  prismaMock.campaign.findFirst.mockImplementation(
    async ({ where }: { where: { id: string; userId: string } }) =>
      DEALS.find((d) => d.id === where.id && d.userId === where.userId) ?? null,
  );
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.batchOperation.findMany.mockResolvedValue([]);
  prismaMock.niche.findMany.mockResolvedValue([]);
  prismaMock.trendAskQuery.create.mockResolvedValue({
    id: "ask-1",
    status: "pending",
  });
  prismaMock.batchOperation.findUnique.mockResolvedValue(null);
  /**
   * ⛳ `$transaction(callback)` — ONE TRANSACTION PER ITEM, which is the shape
   * this route actually uses: it opens a transaction per row so the planner row
   * and its durable idempotency record commit together, and so item 13 failing
   * leaves items 1-12 committed. The old array form here modelled a
   * whole-batch transaction the route does not open, so nothing ran and
   * `scheduledPost.create` was never called with anything to assert on.
   *
   * The `tx` handed to the callback is the same mock client, so
   * `tx.scheduledPost.create`'s arguments stay this file's assertion surface.
   */
  prismaMock.$transaction.mockImplementation(
    async (fn: unknown) =>
      typeof fn === "function"
        ? await (fn as (tx: unknown) => unknown)(prismaMock)
        : await Promise.all(fn as Promise<unknown>[]),
  );
  let n = 0;
  prismaMock.scheduledPost.create.mockImplementation(async () => ({
    id: `post-${n++}`,
  }));
});

/**
 * The whole chain for one ask, ending at the rows the write door created.
 *
 * @param toolArgs the model's raw `propose_planner_rows` arguments, verbatim.
 * @param ctxCampaignName what the ROUTE resolved from the question — null on a
 *   branch that resolved nothing, which is the state this bug lived in.
 */
/**
 * ONE ASK, FROM THE QUESTION THE CREATOR TYPED TO THE ROWS IN THEIR PLANNER.
 *
 * Starts at the REAL `POST /api/inspiration/ask` so the campaign resolution
 * under test is the route's own, on whichever branch the question sends it
 * down — that is the hop the second and third reports both died on, and a
 * helper that hand-fed `campaignName` to the worker would prove nothing about
 * it. The queued job is then handed to the REAL propose tool exactly as the
 * worker hands it over.
 *
 * @param question what the creator typed, verbatim.
 * @param toolArgs the model's raw `propose_planner_rows` arguments, verbatim.
 */
async function askThroughToThePlanner(question: string, toolArgs: string) {
  enqueued.jobs.length = 0;

  const startRes = await startAsk(
    new NextRequest("http://x/api/inspiration/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    }),
  );
  expect(startRes.status, await startRes.text().catch(() => "")).toBe(200);
  const job = enqueued.jobs[0] as {
    context: {
      campaignName?: string | null;
      citations: unknown[];
      widened?: boolean;
    };
    videoUrls?: string[];
  };

  // The worker's own hand-off, byte for byte (worker/inspiration-ask.ts).
  const links = (job.videoUrls ?? []).map((_u, i) => linkItem(i + 1));
  const result = await executeProposeTool(toolArgs, {
    userId: OWNER,
    citations: job.context.citations as never,
    links: links as never,
    plannerRows: [],
    campaignName: job.context.campaignName ?? null,
    widened: job.context.widened === true,
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  if (!result.ok) throw new Error("unreachable");

  // ── The card's read door, and then the exact body AskProposalCard posts.
  const cardRes = await readProposal(new Request("http://x"), {
    params: Promise.resolve({ id: result.proposalId }),
  });
  expect(cardRes.status).toBe(200);
  const card = (await cardRes.json()) as {
    campaignId: string | null;
    batchRunId: string;
    items: Array<{ ref: string; scheduledAt: string }>;
  };

  const planRes = await batchPlan(
    new NextRequest("http://x/api/posts/batch-plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batchRunId: card.batchRunId,
        // Byte for byte the card's own spread — a falsy id sends no key.
        ...(card.campaignId ? { campaignId: card.campaignId } : {}),
        items: card.items.map((i) => ({
          ref: i.ref,
          scheduledAt: i.scheduledAt,
        })),
      }),
    }),
  );

  /**
   * ⛳ `?? null` — "NO KEY" AND "null" ARE THE SAME FACT HERE.
   *
   * The route writes `...(rowCampaignId ? { campaignId: rowCampaignId } : {})`,
   * so a row with no deal carries no `campaignId` KEY at all rather than an
   * explicit null. Prisma treats an omitted optional FK on `create` as NULL, so
   * the column lands identically either way and every "lands no deal" case
   * below keeps asserting the literal `null` it always did — the fact under
   * test is the stored deal, not which of the two spellings the route used.
   */
  const writtenDeals = prismaMock.scheduledPost.create.mock.calls.map(
    (c) =>
      (c[0] as { data: { campaignId?: string | null } }).data.campaignId ?? null,
  );
  return {
    routeResolved: job.context.campaignName ?? null,
    planStatus: planRes.status,
    cardCampaignId: card.campaignId,
    writtenDeals,
  };
}

const PHRASLY = ["deal-phrasly", "deal-phrasly", "deal-phrasly"];

describe("the deep-research ask — the ordinary retrieval branch", () => {
  it("the model repeating the deal name back plainly lands the deal", async () => {
    const out = await askThroughToThePlanner(
      "Add 7 videos to Phrasly from the top trending Ai tool videos this week",
      '{"refs":[1,2,3],"campaignName":"Phrasly"}',
    );
    expect(out.routeResolved).toBe("Phrasly");
    // 200, not 201. The confirm door reports a per-item outcome list for a call
    // that may have planned some rows and refused others, so it answers 200
    // whenever it committed — V2's contract, and the canonical one. The
    // property is unchanged: the write door ACCEPTED this batch.
    expect(out.planStatus).toBe(200);
    expect(out.cardCampaignId).toBe("deal-phrasly");
    expect(out.writtenDeals).toEqual(PHRASLY);
  });

  it("the model omitting the argument entirely still lands the deal (#1442)", async () => {
    const out = await askThroughToThePlanner(
      "Add 7 videos to Phrasly from the top trending Ai tool videos this week",
      '{"refs":[1,2,3]}',
    );
    expect(out.writtenDeals).toEqual(PHRASLY);
  });

  it("the model's own unmatchable wording falls back to the route's (#1449)", async () => {
    const out = await askThroughToThePlanner(
      "Add 7 videos to Phrasly from the top trending Ai tool videos this week",
      '{"refs":[1,2,3],"campaignName":"Phrasly campaign"}',
    );
    expect(out.writtenDeals).toEqual(PHRASLY);
  });
});

/**
 * ⛳ HOLE ONE — THE ROUTE BRANCH THAT RESOLVED NO DEAL AT ALL.
 *
 * A pasted link makes the route skip retrieval, and it used to skip campaign
 * resolution with it: the context handed to the worker carried no
 * `campaignName`, so #1449's fallback had nothing to fall back TO and the deal
 * depended entirely on the model happening to write the name bare. A link
 * changes what is RETRIEVED, never which deal the creator named.
 */
describe("the link-only ask", () => {
  const LINK = "https://www.instagram.com/reel/DcUI7ABCDEF/";

  it("resolves the deal on the route, exactly as the retrieval branch does", async () => {
    const out = await askThroughToThePlanner(
      `Add these to Phrasly ${LINK}`,
      '{"linkRefs":[1]}',
    );
    expect(out.routeResolved).toBe("Phrasly");
    expect(out.writtenDeals).toEqual(["deal-phrasly"]);
  });

  it("and the model's own wording cannot take the deal down with it", async () => {
    const out = await askThroughToThePlanner(
      `Add these to Phrasly ${LINK}`,
      '{"linkRefs":[1],"campaignName":"Phrasly campaign"}',
    );
    expect(out.writtenDeals).toEqual(["deal-phrasly"]);
  });
});

/**
 * ⛳ HOLE TWO — TWO MATCHERS FOR ONE JOB.
 *
 * The route turns free text into a deal with `matchAskCampaign` (whole-token
 * containment). The propose tool used to do the same job with exact normalised
 * equality, so the model's own wording resolved to nothing and only #1449's
 * fallback stood between that and an uncategorized planner. Here the route
 * genuinely resolves nothing — a possessive is not a whole-token match — so
 * the fallback is empty and the tool's matcher is the only thing left.
 */
describe("the model's wording is the only thing naming the deal", () => {
  it.each([
    "Phrasly campaign",
    "the Phrasly deal",
    "Phrasly Campaign ",
    "my Phrasly UGC deal",
  ])("%j still lands the deal", async (wording) => {
    const out = await askThroughToThePlanner(
      "Add 7 trending videos to Phrasly's planner this week",
      JSON.stringify({ refs: [1, 2, 3], campaignName: wording }),
    );
    expect(out.routeResolved).toBeNull();
    expect(out.writtenDeals).toEqual(PHRASLY);
  });
});

describe("it can never invent a deal", () => {
  it("an ask naming none lands none", async () => {
    const out = await askThroughToThePlanner(
      "Add 7 trending videos to my planner this week",
      '{"refs":[1,2,3]}',
    );
    expect(out.routeResolved).toBeNull();
    expect(out.cardCampaignId).toBeNull();
    expect(out.writtenDeals).toEqual([null, null, null]);
  });

  it("a name the creator does not own lands none, not somebody else's", async () => {
    const out = await askThroughToThePlanner(
      "Add 7 trending videos to my planner this week",
      '{"refs":[1,2,3],"campaignName":"Someone Else Co"}',
    );
    expect(out.cardCampaignId).toBeNull();
    expect(out.writtenDeals).toEqual([null, null, null]);
  });

  /**
   * A deal name shorter than ASK_NAME_TOKEN_MIN_LENGTH is skipped by the
   * matcher on purpose — a two-letter name matching ordinary prose would
   * attach a deal nobody asked for, and containment matching is precisely what
   * makes that risk real. Pinned so the floor cannot be loosened here.
   */
  it("prose is not a deal name just because a short deal exists", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([
      { id: "deal-ai", name: "AI", masterCampaignId: null },
    ]);
    const out = await askThroughToThePlanner(
      "Add 7 trending videos to my planner this week",
      '{"refs":[1,2,3],"campaignName":"add these to my AI planner"}',
    );
    expect(out.writtenDeals).toEqual([null, null, null]);
  });
});

/**
 * ⛳ HOLE THREE — THE RIGHT NAME, THE WRONG ROW. FOURTH REPORT.
 *
 * ═══ WHAT PRODUCTION ACTUALLY HELD ═════════════════════════════════════════
 * Read from the production database on 2026-08-23, for the owner's own ask
 * *"Add 7 videos to Phrasly from the top trending Ai tool videos this week"*:
 *
 *   Campaign cmr5dy6bd0001ky04iz1u5wn2  "Phrasly"  isMaster = TRUE
 *   Campaign cmpcvm2q00001l504bo0xyafj  "Phrasly"  isMaster = false
 *                                        masterCampaignId = cmr5dy6bd…
 *
 * and the live proposal blob (`ask-proposal:8a9e9b11-0f9d-43ec-877c-…`) read
 * out of production Redis carried `campaignId = cmr5dy6bd0001ky04iz1u5wn2` —
 * THE MASTER. Not null. The three earlier fixes were all aimed at a null.
 *
 * ═══ WHY A MASTER READS AS "UNCATEGORIZED" ═════════════════════════════════
 * An `isMaster` campaign is an admin-owned group TEMPLATE. `GET /api/campaigns`
 * excludes it by design (`isMaster: false`), and the planner builds BOTH its
 * group map and its "UGC Deal" `<select>` options from exactly that list. So a
 * row pointing at a master:
 *   • misses the campaign map  → `brandGroupKey` returns "uncategorized"
 *     (lib/planner/grouping.ts), and
 *   • sets the select to a value that is not among its options → the blue dot
 *     with an EMPTY label the owner photographed.
 * lib/posts/ensure-daily-rows.ts already states the rule in a comment:
 * *"posts tied to them render as uncategorized"*.
 *
 * ═══ THE DEFECT ════════════════════════════════════════════════════════════
 * `executeProposeTool` resolved the deal over EVERY un-archived campaign the
 * caller owns — masters included — and took `matchAskCampaign(...).ids[0]`.
 * For a creator who owns both a master "Phrasly" and their own replica, that
 * first id is whichever row the query returned first, and in production it was
 * the master. `matchAskCampaign`'s `ids` are a RETRIEVAL SCOPE, deliberately
 * master-inclusive (see its docblock and the route's `resolveAskCampaign`);
 * they were never an attachable deal, and one call site read them as one.
 *
 * ⚠️ THE MASTER IS OWNED, SO NOTHING DOWNSTREAM REFUSES IT.
 * `POST /api/posts/batch-plan` re-verifies ownership by `userId`, which a
 * master passes. There is no later gate. This seam is the only place that can
 * decline it, which is why the fix belongs in the query and not in a guard.
 */
describe("the creator owns a MASTER and a replica with the SAME name", () => {
  /** Exactly production's pair, and the master sorts FIRST — as it did there. */
  const MASTER = {
    id: "deal-phrasly-master",
    name: "Phrasly",
    userId: OWNER,
    brandId: null,
    isMaster: true,
    masterCampaignId: null,
  };
  const REPLICA = {
    id: "deal-phrasly",
    name: "Phrasly",
    userId: OWNER,
    brandId: null,
    isMaster: false,
    masterCampaignId: MASTER.id,
  };
  const WORLD = [MASTER, REPLICA];

  beforeEach(() => {
    // Honours `where.isMaster`, because that IS the fix under test: the route
    // must keep seeing the master (retrieval scope), the propose tool must not.
    prismaMock.campaign.findMany.mockImplementation(
      async ({ where }: { where?: { isMaster?: boolean } } = {}) =>
        WORLD.filter((c) =>
          where?.isMaster === undefined ? true : c.isMaster === where.isMaster,
        ).map((c) => ({
          id: c.id,
          name: c.name,
          userId: c.userId,
          brandId: c.brandId,
          isMaster: c.isMaster,
          masterCampaignId: c.masterCampaignId,
        })),
    );
    // The write door's ownership re-check: a master IS owned, so it passes.
    prismaMock.campaign.findFirst.mockImplementation(
      async ({ where }: { where: { id: string; userId: string } }) =>
        WORLD.find((c) => c.id === where.id && c.userId === where.userId) ?? null,
    );
  });

  it("plans the seven mixed-rung rows under the creator's OWN deal, never the master", async () => {
    const out = await askThroughToThePlanner(
      "Add 7 videos to Phrasly from the top trending Ai tool videos this week",
      '{"refs":[1,2,3,4,5,6,7],"campaignName":"Phrasly"}',
    );

    // The route still resolves the NAME — that half was never broken, and the
    // confirm card printing "Phrasly deal" is exactly why three fixes missed.
    expect(out.routeResolved).toBe("Phrasly");
    // 200, not 201 — see the note on the first case in this file.
    expect(out.planStatus).toBe(200);

    // ⛳ THE ASSERTION. The master id is what production stored.
    expect(out.cardCampaignId).toBe(REPLICA.id);
    expect(out.writtenDeals).toHaveLength(7);
    expect(out.writtenDeals).toEqual(Array(7).fill(REPLICA.id));
    expect(out.writtenDeals).not.toContain(MASTER.id);
  });

  it("the model's own wording reaches the same row, not the master", async () => {
    const out = await askThroughToThePlanner(
      "Add 7 trending videos to Phrasly's planner this week",
      '{"refs":[1,2,3],"campaignName":"the Phrasly deal"}',
    );
    expect(out.writtenDeals).toEqual(Array(3).fill(REPLICA.id));
  });

  /**
   * The negative that keeps the fix honest: a creator whose ONLY row of that
   * name is a master has no deal the planner can render, so the rows must land
   * with NO deal rather than with an id the planner will not show. A silent
   * "uncategorized" that the agent DECLARED is a bug; one it never claimed is
   * the correct outcome.
   */
  it("a master with no replica lands no deal at all", async () => {
    prismaMock.campaign.findMany.mockImplementation(
      async ({ where }: { where?: { isMaster?: boolean } } = {}) =>
        (where?.isMaster === false ? [] : [MASTER]).map((c) => ({
          id: c.id,
          name: c.name,
          userId: c.userId,
          brandId: c.brandId,
          isMaster: c.isMaster,
          masterCampaignId: c.masterCampaignId,
        })),
    );
    const out = await askThroughToThePlanner(
      "Add 7 videos to Phrasly from the top trending Ai tool videos this week",
      '{"refs":[1,2,3],"campaignName":"Phrasly"}',
    );
    expect(out.cardCampaignId).toBeNull();
    expect(out.writtenDeals).toEqual([null, null, null]);
  });
});
