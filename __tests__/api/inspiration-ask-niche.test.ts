/**
 * `POST /api/inspiration/ask` — THE NICHE IN THE TYPED WORDS.
 *
 * Owner report, live use 2026-08-16: *"Find the top 10 viral videos in Ai tool
 * from this week"* returned a college video, a coding video, a gym video and a
 * study video. The route took `nicheId` ONLY from `parsed.data.nicheId` — the
 * dropdown — and nothing parsed a niche out of the question, so "in Ai tool"
 * was silently dropped and the search ran with no niche at all.
 *
 * Every assertion below is on the ARGUMENTS the route actually hands to
 * retrieval, not on a mock's return value. Deleting `resolveAskNiche` turns
 * every test in the first block red.
 *
 * ⚠️ No database and no LLM — Prisma, retrieval and the queue are stubs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const captured = vi.hoisted(() => ({
  jobs: [] as Array<Record<string, any>>,
  retrievalFilters: [] as Array<Record<string, any>>,
  scriptFilters: [] as Array<Record<string, any>>,
  aspect: null as "script" | "hook" | null,
}));

/** The real production rows, as spelled in the `Niche` table. */
const NICHE_ROWS = [
  { id: "n-ai", name: "Ai tool" },
  { id: "n-study", name: "Study" },
  { id: "n-fitness", name: "Fitness" },
];

vi.mock("@/lib/feature-flags", () => ({ INSPIRATION_ASK_DISABLED: false }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
}));
// ⚠️ 2026-08-31 — the admission gate on POST /api/inspiration/ask moved from
// `requireSoftwareFeatureUser` (every sold tier) to `requireResearchAgentUser`
// (MAX / ADMIN / active trial). Owner: *"Allow the new pro plan to have the
// inspiration page but don't allow them to have the ripple agent"* (commit
// a2355efb3). Admission is not what this file pins — niche resolution is — so
// the caller is simply admitted, as before.
vi.mock("@/lib/plan", () => ({
  requireResearchAgentUser: async () => ({ userId: "creator-1", error: null }),
}));
vi.mock("@/lib/plan-entitlement", () => ({
  EFFECTIVE_PLAN_SELECT: {},
  isProTierFeatureEligible: () => true,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: vi.fn(async () => []) },
    niche: { findMany: vi.fn(async () => NICHE_ROWS) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO" })) },
    trendAskQuery: {
      create: vi.fn(async () => ({ id: "ask-1", status: "pending" })),
    },
  },
}));
vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: {
    add: vi.fn(async (_n: string, data: Record<string, any>) => {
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
  retrieveAskContext: vi.fn(async (_q: string, filters: Record<string, any>) => {
    captured.retrievalFilters.push(filters);
    return {
      citations: [],
      videoBlocks: ["[1] a"],
      contextBlocks: ["[1] a"],
      widened: false,
      intent: {
        entity: "video",
        ambiguous: false,
        popularityRanked: true,
        aspect: captured.aspect,
      },
    };
  }),
}));
vi.mock("@/lib/inspiration/ask-scripts", () => ({
  findScripts: vi.fn(async (filters: Record<string, any>) => {
    captured.scriptFilters.push(filters);
    return { items: [], requestedLimit: 10, appliedLimit: 10 };
  }),
}));

const route = await import("@/app/api/inspiration/ask/route");

/** The owner's question, verbatim. */
const QUESTION = "Find the top 10 viral videos in Ai tool from this week";

function ask(body: Record<string, unknown>) {
  return new NextRequest("https://t/api/inspiration/ask", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** The filters retrieval was actually called with. */
function filters(): Record<string, any> {
  return captured.retrievalFilters[captured.retrievalFilters.length - 1]!;
}

beforeEach(() => {
  vi.clearAllMocks();
  captured.jobs = [];
  captured.retrievalFilters = [];
  captured.scriptFilters = [];
  captured.aspect = null;
});

describe("the niche is resolved from the question text", () => {
  it("scopes the owner's exact question to the Ai tool niche", async () => {
    await route.POST(ask({ question: QUESTION }));

    // The whole bug: this was `undefined`.
    expect(filters().nicheId).toBe("n-ai");
    expect(filters().nicheName).toBe("Ai tool");
  });

  it("CONSUMES the niche name so it never re-enters retrieval as a keyword", async () => {
    await route.POST(ask({ question: QUESTION }));

    // "tool" clears the 4-character name floor. Left in, it becomes a
    // mandatory ILIKE predicate and zeroes the very niche just selected —
    // the 2026-07-31 Phrasly failure, one table over.
    expect(filters().consumedTokens).toEqual(
      expect.arrayContaining(["ai", "tool"]),
    );
  });

  it("passes the resolved niche to SCRIPT retrieval too", async () => {
    captured.aspect = "script";
    await route.POST(ask({ question: `what do they say in ${QUESTION}` }));

    expect(captured.scriptFilters[0]!.nicheId).toBe("n-ai");
  });

  it("leaves retrieval unscoped when the question names no niche we hold", async () => {
    await route.POST(ask({ question: "top viral gardening videos this week" }));

    expect(filters().nicheId).toBeUndefined();
    expect(filters().nicheName).toBeNull();
  });
});

describe("an explicit dropdown choice always wins over the prose", () => {
  it("uses the posted nicheId even when the text names a different niche", async () => {
    await route.POST(ask({ question: QUESTION, nicheId: "n-study" }));

    // A dropdown choice is a statement; a match against prose is a guess.
    expect(filters().nicheId).toBe("n-study");
    expect(filters().nicheName).toBe("Study");
  });

  it("re-verifies the posted id against the table rather than trusting it", async () => {
    await route.POST(ask({ question: QUESTION, nicheId: "n-does-not-exist" }));

    expect(filters().nicheId).toBeUndefined();
    expect(filters().nicheName).toBeNull();
  });
});
