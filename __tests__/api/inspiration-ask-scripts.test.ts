/**
 * `POST /api/inspiration/ask` — script retrieval and the agent's act grant.
 *
 * Two properties:
 *
 *   ① ⚠️ SUPERSEDED 2026-08-31 — WAS "LITE CAN LOOK, PRO/MAX CAN ACT".
 *      It read: *"A LITE ask gets NO transcripts and NO permission to propose
 *      planner rows. Both ride the SAME boolean the pasted-link drop already
 *      uses (`isProTierFeatureEligible`)"*. That described a route whose
 *      admission was `requireSoftwareFeatureUser` and which therefore had to
 *      serve LITE a shallower agent.
 *
 *      Owner, 2026-08-31, verbatim: *"Allow the new pro plan to have the
 *      inspiration page but don't allow them to have the ripple agent"*. LITE
 *      moved with PRO — the cheaper tier cannot keep a feature the tier above
 *      it is denied — so admission is `requireResearchAgentUser`
 *      (`RESEARCH_AGENT_PLANS = ["MAX","ADMIN"]`, plus an active trial, which
 *      resolves to MAX). NEITHER LITE NOR PRO REACHES THIS ROUTE AT ALL: the
 *      403 is the whole answer, and it is asserted below.
 *
 *      The DEPTH SPLIT is still live code and still pinned. The route asks
 *      `isProTierFeatureEligible` rather than hard-coding `fullAgent = true`,
 *      as the belt to that guard's braces, so the shallow-path case is kept —
 *      it now pins a PREDICATE that protects a future widening, not a live
 *      cohort.
 *
 *   ② RETRIEVAL IS THE ROUTE'S JOB, NOT THE MODEL'S. The filters handed to
 *      `findScripts` are parsed here, deterministically, before the prompt
 *      exists. That is what caps the worker's tool loop at one extra round
 *      trip: the model chooses what to PROPOSE, never what to FETCH.
 *
 * ⚠️ No database and no LLM — retrieval, the queue and Prisma are all stubs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const gates = vi.hoisted(() => ({ pro: true, researchAgent: true }));
const captured = vi.hoisted(() => ({
  jobs: [] as Array<Record<string, any>>,
  scriptFilters: [] as Array<Record<string, any>>,
  scriptItems: [] as unknown[],
  aspect: "script" as "script" | "hook" | null,
}));

vi.mock("@/lib/feature-flags", () => ({ INSPIRATION_ASK_DISABLED: false }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
}));
// ⚠️ 2026-08-31 — ADMISSION, which is now the whole tier story (see the header).
// `requireResearchAgentUser` replaced `requireSoftwareFeatureUser` on this route
// in commit a2355efb3. It is mocked as a real DOOR, not a stub that always
// admits, because the refusals below are what pin the new matrix: a refused
// caller must never reach retrieval or the queue.
vi.mock("@/lib/plan", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireResearchAgentUser: async () =>
      gates.researchAgent
        ? { userId: "creator-1", error: null }
        : {
            userId: null,
            error: NextResponse.json(
              { error: "This is a Max feature. Upgrade to access it." },
              { status: 403 },
            ),
          },
  };
});
vi.mock("@/lib/plan-entitlement", () => ({
  EFFECTIVE_PLAN_SELECT: {},
  isProTierFeatureEligible: () => gates.pro,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: vi.fn(async () => []) },
    // The route now resolves the niche from the QUESTION TEXT as well as from
    // the dropdown (see `resolveAskNiche`), so it reads the whole small table
    // instead of one row by id.
    niche: { findMany: vi.fn(async () => []) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO" })) },
    trendAskQuery: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({ id: "ask-1", status: "pending" })),
    },
  },
}));
vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: {
    add: vi.fn(async (_name: string, data: Record<string, any>) => {
      captured.jobs.push(data);
    }),
  },
}));
vi.mock("@/lib/inspiration/search", () => ({
  MissingOpenAIKeyError: class extends Error {},
}));
vi.mock("@/lib/inspiration/ask-links", () => ({
  extractVideoUrls: () => ({ urls: [], excess: [] }),
}));
vi.mock("@/lib/inspiration/ask", () => ({
  retrieveAskContext: vi.fn(async () => ({
    citations: [
      {
        kind: "video",
        index: 1,
        trendVideoId: "trend-1",
        postUrl: "https://t/1",
        platform: "TIKTOK",
        creatorHandle: "c1",
        hook: null,
        format: null,
        thumbnailUrl: null,
        viewCount: 1,
        likeCount: 0,
        source: "TREND_VIDEO",
      },
    ],
    videoBlocks: ["[1] a"],
    contextBlocks: ["[1] a"],
    widened: false,
    intent: { entity: "video", ambiguous: false, popularityRanked: false, aspect: captured.aspect },
  })),
}));
vi.mock("@/lib/inspiration/ask-scripts", () => ({
  findScripts: vi.fn(async (filters: Record<string, any>) => {
    captured.scriptFilters.push(filters);
    return {
      items: captured.scriptItems,
      requestedLimit: filters.limit ?? 10,
      appliedLimit: Math.min(filters.limit ?? 10, 25),
    };
  }),
}));

const route = await import("@/app/api/inspiration/ask/route");

function ask(question: string) {
  return new NextRequest("https://t/api/inspiration/ask", {
    method: "POST",
    body: JSON.stringify({ question }),
  });
}

function script(overrides: Record<string, unknown> = {}) {
  return {
    id: "trend-1",
    source: "TREND_VIDEO",
    platform: "TIKTOK",
    creatorHandle: "lj_tradez",
    postUrl: "https://t/1",
    caption: null,
    hook: "Stop scrolling",
    format: "talking head",
    viewCount: 12345,
    likeCount: 10,
    postedAt: new Date("2026-08-01T00:00:00Z"),
    transcript: "so here is the thing",
    transcriptTruncated: false,
    transcriptLength: 20,
    ...overrides,
  };
}

/** The job the route actually enqueued. */
function enqueuedJob(): Record<string, any> {
  return captured.jobs[captured.jobs.length - 1]!;
}

/** The context the route actually enqueued. */
function enqueuedContext(): Record<string, any> {
  return enqueuedJob().context;
}

beforeEach(() => {
  vi.clearAllMocks();
  gates.pro = true;
  gates.researchAgent = true;
  captured.jobs = [];
  captured.scriptFilters = [];
  captured.scriptItems = [script()];
  captured.aspect = "script";
});

// ═══════════════════════════════════════════════════════════════════════════
// ① THE AGENT IS A MAX FEATURE (2026-08-31). Was "LITE can look, PRO/MAX can
//    act" — see the supersession note in the file header.
// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ transcripts and the act grant are MAX / ADMIN / trial only", () => {
  // Renamed from "a PRO ask gets the scripts and may propose". Same assertions,
  // different cohort: PRO no longer reaches this line, and an ADMITTED caller
  // (MAX, ADMIN, or an active trial — *"Trial gets max feature set"*, owner
  // 2026-08-31) is PRO-tier-or-better by construction, so `fullAgent` is true.
  it("an ADMITTED ask (MAX / ADMIN / trial) gets the scripts and may propose", async () => {
    await route.POST(ask("pull the scripts for @lj_tradez"));

    const ctx = enqueuedContext();
    // The act grant rides on the JOB, not the context — the worker reads
    // `job.data.canPropose` (worker/inspiration-ask.ts).
    expect(enqueuedJob().canPropose).toBe(true);
    expect(ctx.scriptNote).toContain("so here is the thing");
  });

  // Was "a PRO ask gets the scripts and may propose". PRO keeps the whole
  // inspiration library — browsing, semantic search, trending, the scraper —
  // and loses exactly this route. Same coverage, new truth.
  it("a PRO ask is REFUSED at the door — 403, and nothing is enqueued", async () => {
    gates.researchAgent = false;

    const res = await route.POST(ask("pull the scripts for @lj_tradez"));

    expect(res.status).toBe(403);
    expect(captured.jobs).toHaveLength(0);
    // ⛳ AND THE QUERY NEVER RAN. A refusal that still pays for retrieval is a
    // refusal in name only — this route's costs are a pgvector read and an
    // up-to-18-minute worker job.
    const { findScripts } = await import("@/lib/inspiration/ask-scripts");
    expect(findScripts).not.toHaveBeenCalled();
  });

  // Was "a LITE ask gets NEITHER — no transcript reaches it, and it cannot act",
  // which pinned LITE's CAPPED agent (`capAskContext`,
  // `LIMITED_ASK_CITATION_CAP`). LITE moved with PRO on 2026-08-31: the cheaper
  // tier cannot keep a feature the tier above it is denied. It is now the same
  // 403 PRO gets, at the same door.
  it("a LITE ask is refused at the SAME door, not served a capped agent", async () => {
    gates.researchAgent = false;

    const res = await route.POST(ask("pull the scripts for @lj_tradez"));

    expect(res.status).toBe(403);
    expect(captured.jobs).toHaveLength(0);
  });

  // ⛳ THE BELT TO THAT GUARD'S BRACES, AND THE REASON THE DEPTH SPLIT SURVIVES
  // AS LIVE CODE. Nothing resolves to the shallow path today, so this case
  // pins a PREDICATE, not a cohort: if admission is ever widened again, a
  // newly-admitted non-PRO-tier caller must still get no transcript and no act
  // grant, rather than silently inheriting the full agent.
  it("a caller admitted at the door but below the PRO tier still gets NEITHER", async () => {
    gates.pro = false;

    await route.POST(ask("pull the scripts for @lj_tradez"));

    const ctx = enqueuedContext();
    expect(enqueuedJob().canPropose).toBe(false);
    expect(ctx.scriptNote).toBeUndefined();
    const { findScripts } = await import("@/lib/inspiration/ask-scripts");
    expect(findScripts).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ② RETRIEVAL IS DETERMINISTIC AND HAPPENS HERE
// ═══════════════════════════════════════════════════════════════════════════

describe("the route parses the filters, the model never chooses them", () => {
  it("passes handle, platform and quantity through to findScripts", async () => {
    await route.POST(ask("give me the top 12 tiktok scripts from @lj_tradez"));

    expect(captured.scriptFilters[0]).toMatchObject({
      creatorHandles: ["lj_tradez"],
      platform: "TIKTOK",
      limit: 12,
    });
  });

  it("reuses the ONE time parser — a window narrows scripts too", async () => {
    await route.POST(ask("what scripts worked this week"));

    const f = captured.scriptFilters[0]!;
    expect(f.postedAfter).toBeInstanceOf(Date);
    expect(f.postedBefore).toBeInstanceOf(Date);
    expect(f.postedAfter.getTime()).toBeLessThan(f.postedBefore.getTime());
  });

  it("leaves an untimed question unnarrowed", async () => {
    await route.POST(ask("pull the scripts for @lj_tradez"));

    expect(captured.scriptFilters[0]!.postedAfter).toBeUndefined();
    expect(captured.scriptFilters[0]!.postedBefore).toBeUndefined();
  });

  it("does not pay for scripts on a question that did not ask for them", async () => {
    captured.aspect = "hook";

    await route.POST(ask("what hooks are working"));

    const { findScripts } = await import("@/lib/inspiration/ask-scripts");
    expect(findScripts).not.toHaveBeenCalled();
    expect(enqueuedContext().scriptNote).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE SCRIPT SECTION MUST NOT DISTURB THE [n] NUMBERING
// ═══════════════════════════════════════════════════════════════════════════

describe("scripts are evidence, not citations", () => {
  it("never joins videoBlocks — the [n] markers the tool's refs resolve against", async () => {
    await route.POST(ask("pull the scripts"));

    const ctx = enqueuedContext();
    expect(ctx.videoBlocks).toEqual(["[1] a"]);
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.scriptNote).toMatch(/do NOT give them \[n\] citation numbers/i);
  });

  it("states a shortfall out loud instead of implying it read everything", async () => {
    captured.scriptItems = [script()];

    await route.POST(ask("give me 20 scripts"));

    // 20 asked for, 1 came back with a usable transcript — the answer has to
    // be able to say so.
    expect(enqueuedContext().scriptNote).toMatch(/only 1 of the 20/i);
  });

  it("adds nothing at all when no script came back", async () => {
    captured.scriptItems = [];

    await route.POST(ask("pull the scripts"));

    expect(enqueuedContext().scriptNote).toBeUndefined();
  });
});
