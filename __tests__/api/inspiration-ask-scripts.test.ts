/**
 * `POST /api/inspiration/ask` — script retrieval and the agent's act grant.
 *
 * Two properties:
 *
 *   ① LITE CAN LOOK, PRO/MAX CAN ACT. A LITE ask gets NO transcripts and NO
 *      permission to propose planner rows. Both ride the SAME boolean the
 *      pasted-link drop already uses (`isProTierFeatureEligible`), deliberately
 *      — a second entitlement check here is a second thing that can disagree
 *      with what `GET /api/user/plan` tells the panel.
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

const gates = vi.hoisted(() => ({ pro: true }));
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
vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: async () => ({ userId: "creator-1", error: null }),
}));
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
  captured.jobs = [];
  captured.scriptFilters = [];
  captured.scriptItems = [script()];
  captured.aspect = "script";
});

// ═══════════════════════════════════════════════════════════════════════════
// ① LITE CAN LOOK, PRO/MAX CAN ACT
// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ transcripts and the act grant are PRO/MAX only", () => {
  it("a PRO ask gets the scripts and may propose", async () => {
    await route.POST(ask("pull the scripts for @lj_tradez"));

    const ctx = enqueuedContext();
    // The act grant rides on the JOB, not the context — the worker reads
    // `job.data.canPropose` (worker/inspiration-ask.ts).
    expect(enqueuedJob().canPropose).toBe(true);
    expect(ctx.scriptNote).toContain("so here is the thing");
  });

  it("a LITE ask gets NEITHER — no transcript reaches it, and it cannot act", async () => {
    gates.pro = false;

    await route.POST(ask("pull the scripts for @lj_tradez"));

    const ctx = enqueuedContext();
    expect(enqueuedJob().canPropose).toBe(false);
    expect(ctx.scriptNote).toBeUndefined();
    // ⛳ AND THE QUERY NEVER RAN. "LITE gets no script retrieval" has to mean
    // the read does not happen, not that its result is filtered afterwards.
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
