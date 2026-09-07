import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  userFindUniqueMock,
  retrieveAskContextMock,
  askQueueAddMock,
  trendAskQueryCreateMock,
  trendAskQueryFindManyMock,
  campaignFindManyMock,
  nicheFindUniqueMock,
  nicheFindManyMock,
  MissingOpenAIKeyError,
} = vi.hoisted(() => {
  class MissingOpenAIKeyError extends Error {
    constructor() {
      super("missing key");
      this.name = "MissingOpenAIKeyError";
    }
  }
  return {
    requireProUserMock: vi.fn(),
    userFindUniqueMock: vi.fn(),
    retrieveAskContextMock: vi.fn(),
    askQueueAddMock: vi.fn(),
    trendAskQueryCreateMock: vi.fn(),
    trendAskQueryFindManyMock: vi.fn(),
    campaignFindManyMock: vi.fn(),
    nicheFindUniqueMock: vi.fn(),
    nicheFindManyMock: vi.fn(),
    MissingOpenAIKeyError,
  };
});

// Mutable feature-flag mock — tests flip INSPIRATION_ASK_DISABLED per case
// instead of reading the real (hardcoded true) export, matching the
// worker/inspiration-ask.test.ts pattern.
const featureFlags = vi.hoisted(() => ({ INSPIRATION_ASK_DISABLED: false }));
vi.mock("@/lib/feature-flags", () => featureFlags);

// ⚠️ 2026-08-31 — the route moved to `requireResearchAgentUser` (MAX / ADMIN
// / trial). Owner: PRO gets the inspiration page but not the ripple agent.
vi.mock("@/lib/plan", () => ({ requireResearchAgentUser: requireProUserMock }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendAskQuery: {
      create: trendAskQueryCreateMock,
      findMany: trendAskQueryFindManyMock,
    },
    // 2026-07-29: the route now resolves the campaign a question names, so it
    // can scope retrieval to the creators actually attached to that campaign.
    campaign: { findMany: campaignFindManyMock },
    niche: { findUnique: nicheFindUniqueMock, findMany: nicheFindManyMock },
    // 2026-08-16: the route re-reads the caller's entitlement columns to
    // decide FULL vs LIMITED agent depth. Since 2026-08-31 admission is
    // requireResearchAgentUser (MAX / ADMIN / trial), so on the live path this
    // only ever answers FULL; it stays a predicate as the belt to that guard's
    // braces.
    user: { findUnique: userFindUniqueMock },
  },
}));
vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: { add: askQueueAddMock },
}));
// Only retrieval is stubbed. `capAskContext` deliberately lives in the PURE
// lib/agent/ripple-agent-route module instead of here, so the LIMITED-tier
// tests below exercise the real cap rather than a stub of it.
vi.mock("@/lib/inspiration/ask", () => ({
  retrieveAskContext: retrieveAskContextMock,
}));
// ask-intent is a pure module — use the REAL matcher so the campaign-resolution
// tests below exercise the actual name-matching rules, not a stub.
vi.mock("@/lib/inspiration/search", () => ({ MissingOpenAIKeyError }));
// Audit P0-6: the route now applies a per-user rate limit. Stub it to always
// allow so these tests exercise the route logic, not the limiter.
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
}));

import { GET, POST } from "@/app/api/inspiration/ask/route";

function makeGetReq(params?: Record<string, string>): NextRequest {
  const url = new URL("http://localhost/api/inspiration/ask");
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  }
  return new NextRequest(url.toString(), { method: "GET" });
}

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/inspiration/ask", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const citation = {
  index: 1,
  trendVideoId: "v1",
  postUrl: "https://t/1",
  platform: "TIKTOK",
  creatorHandle: "alice",
  hook: "Did you know?",
  format: "POV hook",
};

beforeEach(() => {
  vi.clearAllMocks();
  featureFlags.INSPIRATION_ASK_DISABLED = false;
  // Default: the caller has no campaigns, so no campaign scope is resolved.
  campaignFindManyMock.mockResolvedValue([]);
  nicheFindUniqueMock.mockResolvedValue(null);
  // The prose branch: with no `nicheId` posted, the route reads the (global,
  // admin-authored) niche list and looks for a name the question mentions.
  nicheFindManyMock.mockResolvedValue([]);
  // Default: a genuinely paying PRO subscriber, i.e. the FULL agent. Every
  // pre-existing assertion in this file describes the full-depth behaviour, so
  // this default keeps them describing the same thing.
  userFindUniqueMock.mockResolvedValue({
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_live",
    trialDecisionMade: true,
  });
});

describe("GET /api/inspiration/ask", () => {
  it("returns the caller's rows ordered newest-first", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const now = new Date("2026-01-02T00:00:00Z");
    const older = new Date("2026-01-01T00:00:00Z");
    trendAskQueryFindManyMock.mockResolvedValue([
      { id: "q2", question: "Q2", answer: "A2", status: "done", createdAt: now },
      { id: "q1", question: "Q1", answer: "A1", status: "done", createdAt: older },
    ]);

    const res = await GET(makeGetReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items).toHaveLength(2);
    expect(body.items[0].id).toBe("q2");
    expect(body.items[1].id).toBe("q1");
    // nextCursor is null when fewer than PAGE_SIZE items are returned.
    expect(body.nextCursor).toBeNull();

    // Ensure the query filters by the caller's userId.
    expect(trendAskQueryFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "u1" }),
        orderBy: { createdAt: "desc" },
      }),
    );
  });

  it("does not return rows belonging to other users", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    // The mock only returns rows matching the prisma query — here we simulate
    // that Prisma returns nothing because no rows belong to u1.
    trendAskQueryFindManyMock.mockResolvedValue([]);

    const res = await GET(makeGetReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items).toHaveLength(0);
    // Prisma was called with the correct userId filter.
    const call = trendAskQueryFindManyMock.mock.calls[0][0];
    expect(call.where.userId).toBe("u1");
  });

  it("returns nextCursor when exactly PAGE_SIZE rows are returned", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const rows = Array.from({ length: 50 }, (_, i) => ({
      id: `q${i}`,
      question: `Q${i}`,
      answer: null,
      status: "pending",
      createdAt: new Date(`2026-01-${String(50 - i).padStart(2, "0")}T00:00:00Z`),
    }));
    trendAskQueryFindManyMock.mockResolvedValue(rows);

    const res = await GET(makeGetReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items).toHaveLength(50);
    expect(body.nextCursor).toBe(rows[49]!.createdAt.toISOString());
  });

  it("passes the before cursor as a createdAt lt filter", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    trendAskQueryFindManyMock.mockResolvedValue([]);
    const cursor = "2026-01-10T00:00:00.000Z";

    await GET(makeGetReq({ before: cursor }));

    const call = trendAskQueryFindManyMock.mock.calls[0][0];
    expect(call.where.createdAt).toEqual({ lt: new Date(cursor) });
  });

  it("returns 403 for a non-Pro user", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await GET(makeGetReq());
    expect(res.status).toBe(403);
    expect(trendAskQueryFindManyMock).not.toHaveBeenCalled();
  });

  // Fix #30: an unparseable `before` used to become an Invalid Date, which
  // Prisma rejects with an unhandled 500 — and a silently-ignored bad cursor
  // would widen the page instead. Reject it with a clear 400.
  it("returns 400 for an unparseable `before` cursor instead of 500ing", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });

    const res = await GET(makeGetReq({ before: "garbage" }));

    expect(res.status).toBe(400);
    expect(trendAskQueryFindManyMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/inspiration/ask", () => {
  it("retrieves context, creates a pending row, enqueues a job (happy path)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockResolvedValue({
      citations: [citation],
      videoBlocks: ["[1] ..."],
    });
    trendAskQueryCreateMock.mockResolvedValue({ id: "q1", status: "pending" });

    const res = await POST(makeReq({ question: "What hooks work best?" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe("q1");
    expect(body.status).toBe("pending");
    expect(body.citations).toHaveLength(1);

    // Pending row created WITH the retrieved citations (the regression fix —
    // the retrieval context is ephemeral, so this is the only chance to
    // persist what the answer will cite), then a job enqueued carrying the
    // context.
    expect(trendAskQueryCreateMock).toHaveBeenCalledWith({
      data: {
        userId: "u1",
        question: "What hooks work best?",
        status: "pending",
        citations: [citation],
      },
    });
    expect(askQueueAddMock).toHaveBeenCalledTimes(1);
    const [, jobData] = askQueueAddMock.mock.calls[0];
    expect(jobData.askQueryId).toBe("q1");
    expect(jobData.question).toBe("What hooks work best?");
    expect(jobData.context.videoBlocks).toHaveLength(1);
    // No links in this question — undefined, not an empty array, so the
    // BullMQ payload stays byte-identical to before this feature.
    expect(jobData.videoUrls).toBeUndefined();
    expect(jobData.excessVideoLinkCount).toBeUndefined();
  });

  it("still enqueues the job — flagged corpusEmpty: true — when retrieval finds nothing and no link was pasted (2026-07-24 security-fix follow-up, verifier M1: no canned refusal)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockResolvedValue({ citations: [], videoBlocks: [] });
    trendAskQueryCreateMock.mockResolvedValue({ id: "q2", status: "pending" });

    const res = await POST(makeReq({ question: "What hooks work best?" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    // Never a synchronous "done" — the agent answers via the normal worker
    // job path, from trained knowledge + web research instead of a static
    // refusal (owner's standing directive).
    expect(body.status).toBe("pending");
    expect(body.citations).toEqual([]);
    expect(trendAskQueryCreateMock).toHaveBeenCalledWith({
      data: {
        userId: "u1",
        question: "What hooks work best?",
        status: "pending",
        citations: [],
      },
    });
    expect(askQueueAddMock).toHaveBeenCalledTimes(1);
    const [, jobData] = askQueueAddMock.mock.calls[0];
    expect(jobData.askQueryId).toBe("q2");
    // corpusEmpty tells the worker to thread ASK_EMPTY_CORPUS_NOTE into the
    // prompt and force the generative (web-capable) tier.
    expect(jobData.corpusEmpty).toBe(true);
  });

  it("does not set corpusEmpty on the happy path (corpus hits present)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockResolvedValue({
      citations: [citation],
      videoBlocks: ["[1] ..."],
    });
    trendAskQueryCreateMock.mockResolvedValue({ id: "q1", status: "pending" });

    await POST(makeReq({ question: "What hooks work best?" }));

    const [, jobData] = askQueueAddMock.mock.calls[0];
    // undefined, not false — keeps the BullMQ payload byte-identical to
    // before this feature in the non-empty-corpus case.
    expect(jobData.corpusEmpty).toBeUndefined();
  });

  /**
   * ═══ THE DEPTH PREDICATE, NOW BEHIND A NARROWER DOOR ══════════════════════
   * Owner, 2026-08-16: the full Ripple agent is PRO/MAX; LITE kept the
   * inspiration library and a LIMITED agent, and admission
   * (`requireSoftwareFeatureUser`) admitted LITE, so the whole tier difference
   * lived in these two behaviours.
   *
   * ⚠️ 2026-08-31 — ADMISSION NARROWED TO `requireResearchAgentUser`
   * (MAX / ADMIN / trial). Owner: *"Allow the new pro plan to have the
   * inspiration page but don't allow them to have the ripple agent"*, and LITE
   * moved with PRO rather than keeping a feature the tier above it is denied.
   * No LITE row reaches this route any more.
   *
   * These cases are KEPT, and they are not vacuous: the route still asks
   * `isProTierFeatureEligible` rather than hard-coding `fullAgent = true`, so
   * this describe is what proves the depth split still WORKS if admission is
   * ever widened again. It pins a predicate, not a live cohort — the live
   * refusal is pinned in lib/__tests__/plan-access-guards-edge-cases.test.ts.
   */
  describe("agent depth: LIMITED (the capped path, no longer reachable at the door)", () => {
    /** A genuinely paying LITE row: real subscription, no trial funding. */
    const LITE_USER = {
      plan: "LITE",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
    };

    it("still ADMITS a LITE caller — the limit is depth, not access", async () => {
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      userFindUniqueMock.mockResolvedValue(LITE_USER);
      retrieveAskContextMock.mockResolvedValue({
        citations: [citation],
        videoBlocks: ["[1] ..."],
      });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q-lite", status: "pending" });

      const res = await POST(makeReq({ question: "What hooks are working?" }));
      expect(res.status).toBe(200);
      expect(askQueueAddMock).toHaveBeenCalledTimes(1);
    });

    it("caps the retrieved citations, and the cap reaches BOTH the job and the response", async () => {
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      userFindUniqueMock.mockResolvedValue(LITE_USER);
      const many = Array.from({ length: 9 }, (_, i) => ({
        ...citation,
        index: i + 1,
        videoId: `v${i}`,
      }));
      retrieveAskContextMock.mockResolvedValue({
        citations: many,
        videoBlocks: many.map((_, i) => `[${i + 1}] block`),
        contextBlocks: many.map((_, i) => `[${i + 1}] block`),
      });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q-lite2", status: "pending" });

      const res = await POST(makeReq({ question: "What hooks are working?" }));
      const body = await res.json();

      // The response feeds the client's Sources rail and the persisted
      // citations column, so a cap that only reached the prompt would leave a
      // LITE creator looking at nine source cards under a three-source answer.
      expect(body.citations).toHaveLength(3);
      const [, jobData] = askQueueAddMock.mock.calls[0];
      expect(jobData.context.videoBlocks).toHaveLength(3);
      // And the row that gets persisted carries the capped set too.
      expect(trendAskQueryCreateMock.mock.calls[0][0].data.citations).toHaveLength(3);
    });

    it("does NOT cap a full-agent (PRO) caller", async () => {
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      // beforeEach already seeds a paying PRO row.
      const many = Array.from({ length: 9 }, (_, i) => ({
        ...citation,
        index: i + 1,
        videoId: `v${i}`,
      }));
      retrieveAskContextMock.mockResolvedValue({
        citations: many,
        videoBlocks: many.map((_, i) => `[${i + 1}] block`),
        contextBlocks: many.map((_, i) => `[${i + 1}] block`),
      });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q-pro", status: "pending" });

      const res = await POST(makeReq({ question: "What hooks are working?" }));
      const body = await res.json();
      expect(body.citations).toHaveLength(9);
    });

    it("drops pasted video links, so no transcript is ever retrieved for LITE", async () => {
      // Pasting a link is the ONLY way a transcript enters an answer in this
      // product (corpus video blocks carry hook + caption, never a transcript
      // — see formatVideoBlock). So "no script retrieval below the full agent"
      // is exactly this, and it is also the expensive half: dropping the links
      // is what stops the worker's yt-dlp fetch and ASR spend.
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      userFindUniqueMock.mockResolvedValue(LITE_USER);
      retrieveAskContextMock.mockResolvedValue({ citations: [], videoBlocks: [] });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q-lite3", status: "pending" });

      const res = await POST(
        makeReq({
          question:
            "What do you think of https://www.tiktok.com/@user/video/7123456789012345678 ?",
        }),
      );

      expect(res.status).toBe(200);
      const [, jobData] = askQueueAddMock.mock.calls[0];
      // Dropped, not refused: the question is still answered from the corpus.
      expect(jobData.videoUrls).toBeUndefined();
      expect(jobData.excessVideoLinkCount).toBeUndefined();
    });

    it("a TRIAL-funded account is treated as NOT full, even though effectivePlan says MAX", async () => {
      // effectivePlan resolves an active, undecided trial to "MAX". The trial's
      // entitlement is auto-posting / auto-warmup / auto-editing over five
      // videos (owner, 2026-08-14), and the research agent is not among them —
      // isProTierFeatureEligible is the predicate that closes that gap, and
      // this asserts the route reads it rather than the plan name.
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      userFindUniqueMock.mockResolvedValue({
        plan: "MAX",
        trialEndsAt: new Date("2026-08-20T00:00:00Z"),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      });
      retrieveAskContextMock.mockResolvedValue({ citations: [], videoBlocks: [] });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q-trial", status: "pending" });

      await POST(
        makeReq({
          question:
            "What do you think of https://www.tiktok.com/@user/video/7123456789012345678 ?",
        }),
      );
      const [, jobData] = askQueueAddMock.mock.calls[0];
      expect(jobData.videoUrls).toBeUndefined();
    });

    it("fails CLOSED when the entitlement row cannot be read", async () => {
      // A missing row must not silently grant the full agent.
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      userFindUniqueMock.mockResolvedValue(null);
      retrieveAskContextMock.mockResolvedValue({ citations: [], videoBlocks: [] });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q-null", status: "pending" });

      await POST(
        makeReq({
          question:
            "What do you think of https://www.tiktok.com/@user/video/7123456789012345678 ?",
        }),
      );
      const [, jobData] = askQueueAddMock.mock.calls[0];
      expect(jobData.videoUrls).toBeUndefined();
    });
  });

  describe("user-provided video links (owner: not limited to the corpus)", () => {
    it("still enqueues a job when a video link is pasted, even with zero corpus hits", async () => {
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      retrieveAskContextMock.mockResolvedValue({ citations: [], videoBlocks: [] });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q3", status: "pending" });

      const question =
        "What do you think of https://www.tiktok.com/@user/video/7123456789012345678 ?";
      const res = await POST(makeReq({ question }));

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("pending");
      // No corpus hits, so no citations — but the job was still enqueued.
      expect(askQueueAddMock).toHaveBeenCalledTimes(1);
      const [, jobData] = askQueueAddMock.mock.calls[0];
      expect(jobData.videoUrls).toEqual([
        "https://www.tiktok.com/@user/video/7123456789012345678",
      ]);
      expect(jobData.excessVideoLinkCount).toBeUndefined();
    });

    it("caps at 5 links and reports the rest as excessVideoLinkCount", async () => {
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      retrieveAskContextMock.mockResolvedValue({ citations: [], videoBlocks: [] });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q4", status: "pending" });

      const urls = Array.from(
        { length: 7 },
        (_, i) => `https://www.tiktok.com/@user/video/${1000 + i}`,
      );
      const res = await POST(makeReq({ question: `Compare these: ${urls.join(" ")}` }));

      expect(res.status).toBe(200);
      const [, jobData] = askQueueAddMock.mock.calls[0];
      expect(jobData.videoUrls).toHaveLength(5);
      expect(jobData.excessVideoLinkCount).toBe(2);
    });

    it("a video link with no corpus hits still creates a citable row (not a synchronous done/answer row) and does not flag corpusEmpty", async () => {
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      retrieveAskContextMock.mockResolvedValue({ citations: [], videoBlocks: [] });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q5", status: "pending" });

      await POST(
        makeReq({ question: "https://youtu.be/dQw4w9WgXcQ what's the hook?" }),
      );

      // Row is created pending, with no synchronous `answer` field — the
      // worker job path runs instead, exactly the fix for the owner's
      // "shouldn't be limited to the corpus" complaint. A pasted link means
      // the corpus isn't the only source, so corpusEmpty must NOT be set
      // even though there were zero corpus hits.
      const createCall = trendAskQueryCreateMock.mock.calls[0][0];
      expect(createCall.data.status).toBe("pending");
      expect(createCall.data.answer).toBeUndefined();
      const [, jobData] = askQueueAddMock.mock.calls[0];
      expect(jobData.corpusEmpty).toBeUndefined();
    });
  });


  // ─── Time window (owner report, 2026-08) ─────────────────────────────────
  // *"What are the trending formats this week?"* came back with cards reading
  // "trending 2mo ago". The phrase was matched only by the model-tier
  // classifier and never became a retrieval predicate. The ROUTE is where the
  // parse has to happen — it is the only layer that knows both the request
  // instant and the caller's timezone — so these guard that it actually does,
  // and that an UNTIMED question is left exactly as it was.
  describe("time-window scoping", () => {
    beforeEach(() => {
      // NOTE: renamed from requireProUserMock when the PRO/MAX parity lane
      // moved the Ask route off requireMaxUser — the research agent is now a
      // PRO-and-above feature. Semantic conflict: both lanes merged cleanly.
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      retrieveAskContextMock.mockResolvedValue({
        citations: [citation],
        videoBlocks: ["[1] ..."],
      });
      trendAskQueryCreateMock.mockResolvedValue({ id: "qt", status: "pending" });
    });

    it("passes a BOUNDED window to retrieval for 'this week'", async () => {
      await POST(
        makeReq({
          question: "What are the trending formats this week?",
          // UTC-7. The window must be resolved against the CALLER'S local
          // week, not the server's — same reason (and same field) as
          // POST /api/posts/ensure-daily.
          tzOffsetMinutes: 420,
        }),
      );

      const [, filters] = retrieveAskContextMock.mock.calls[0];
      expect(filters.timeWindow).toBeTruthy();
      expect(filters.timeWindow.kind).toBe("this-week");
      expect(filters.timeWindow.label).toBe("this week");
      expect(filters.timeWindow.tzOffsetMinutes).toBe(420);
      // A real, bounded, exactly-one-week interval — not an open-ended "since".
      expect(
        filters.timeWindow.end.getTime() - filters.timeWindow.start.getTime(),
      ).toBe(7 * 86_400_000);
      // Local midnight under UTC-7 is 07:00Z.
      expect(filters.timeWindow.start.toISOString()).toMatch(
        /T07:00:00\.000Z$/,
      );
    });

    it("passes NO window for a question with no time cue", async () => {
      await POST(makeReq({ question: "What hooks work best?" }));
      const [, filters] = retrieveAskContextMock.mock.calls[0];
      expect(filters.timeWindow).toBeNull();
    });

    it("still resolves a window (against UTC) when the client sends no offset", async () => {
      await POST(makeReq({ question: "What formats are trending this week?" }));
      const [, filters] = retrieveAskContextMock.mock.calls[0];
      expect(filters.timeWindow).toBeTruthy();
      expect(filters.timeWindow.tzOffsetMinutes).toBe(0);
    });

    it("rejects an out-of-range timezone offset rather than trusting it", async () => {
      const res = await POST(
        makeReq({ question: "formats this week", tzOffsetMinutes: 5000 }),
      );
      expect(res.status).toBe(400);
      expect(retrieveAskContextMock).not.toHaveBeenCalled();
    });
  });

  it("returns 403 for a non-Pro user (error path)", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await POST(makeReq({ question: "What works?" }));
    expect(res.status).toBe(403);
    expect(retrieveAskContextMock).not.toHaveBeenCalled();
  });

  it("returns 400 when the question is too short", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await POST(makeReq({ question: "a" }));
    expect(res.status).toBe(400);
    expect(retrieveAskContextMock).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid JSON body", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const badReq = new NextRequest("http://localhost/api/inspiration/ask", {
      method: "POST",
      body: "{ broken",
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(badReq);
    expect(res.status).toBe(400);
  });

  it("returns 503 when OpenAI embeddings are unavailable", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockRejectedValue(new MissingOpenAIKeyError());
    const res = await POST(makeReq({ question: "What hooks work?" }));
    expect(res.status).toBe(503);
  });

  it("returns 500 when retrieval throws unexpectedly", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockRejectedValue(new Error("db exploded"));
    const res = await POST(makeReq({ question: "What hooks work?" }));
    expect(res.status).toBe(500);
  });

  describe("owner kill switch — INSPIRATION_ASK_DISABLED (2026-07-11)", () => {
    it("returns 503 and creates no row / enqueues nothing when disabled", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = true;
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });

      const res = await POST(makeReq({ question: "What hooks work best?" }));

      expect(res.status).toBe(503);
      const body = await res.json();
      expect(typeof body.error).toBe("string");
      expect(body.error.length).toBeGreaterThan(0);

      // Fails fast — never reaches retrieval, row creation, or the queue.
      expect(retrieveAskContextMock).not.toHaveBeenCalled();
      expect(trendAskQueryCreateMock).not.toHaveBeenCalled();
      expect(askQueueAddMock).not.toHaveBeenCalled();
    });

    it("resumes the normal happy path once the flag flips back to false", async () => {
      // Mutation smoke check, inline: the same request that 503s above must
      // go through the full happy path once disabled flips off.
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      retrieveAskContextMock.mockResolvedValue({
        citations: [citation],
        videoBlocks: ["[1] ..."],
      });
      trendAskQueryCreateMock.mockResolvedValue({ id: "q1", status: "pending" });

      const res = await POST(makeReq({ question: "What hooks work best?" }));

      expect(res.status).toBe(200);
      expect(trendAskQueryCreateMock).toHaveBeenCalledTimes(1);
      expect(askQueueAddMock).toHaveBeenCalledTimes(1);
    });

    it("does not gate GET (history reading stays available while disabled)", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = true;
      requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
      trendAskQueryFindManyMock.mockResolvedValue([]);

      const res = await GET(makeGetReq());

      expect(res.status).toBe(200);
      expect(trendAskQueryFindManyMock).toHaveBeenCalled();
    });
  });
});

// ─── Campaign scope resolution (owner ruling 2026-07-29) ────────────────────
// "What are the most popular vids for Phrasly right now?" carried no
// campaignId, so retrieval had no campaign to restrict to and a creator from a
// completely different niche was cited. The route now recovers the campaign
// from the question text and passes it down.
describe("POST /api/inspiration/ask — campaign scope", () => {
  beforeEach(() => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockResolvedValue({
      citations: [citation],
      videoBlocks: ["[1] ..."],
      contextBlocks: ["[1] ..."],
    });
    trendAskQueryCreateMock.mockResolvedValue({ id: "q1", status: "pending" });
  });

  it("resolves the campaign named in the question and scopes retrieval to it", async () => {
    campaignFindManyMock.mockResolvedValue([
      { id: "camp_phrasly", name: "Phrasly" },
      { id: "camp_other", name: "Gamble Guru" },
    ]);
    await POST(
      makeReq({ question: "What are the most popular vids for Phrasly right now?" }),
    );
    expect(retrieveAskContextMock).toHaveBeenCalledWith(
      "What are the most popular vids for Phrasly right now?",
      expect.objectContaining({
        campaignIds: ["camp_phrasly"],
        campaignName: "Phrasly",
      }),
    );
  });

  it("only ever considers the caller's OWN unarchived campaigns, masters INCLUDED", async () => {
    campaignFindManyMock.mockResolvedValue([]);
    await POST(makeReq({ question: "top videos for Phrasly" }));
    // Identical visibility to GET /api/campaigns — a campaign the caller cannot
    // see must never be resolvable, nor have its name echoed in a scope note.
    expect(campaignFindManyMock).toHaveBeenCalledWith({
      where: { userId: "u1", archivedAt: null },
      select: { id: true, name: true, masterCampaignId: true },
    });
  });

  it("passes no campaign scope when the question names none", async () => {
    campaignFindManyMock.mockResolvedValue([{ id: "camp_phrasly", name: "Phrasly" }]);
    await POST(makeReq({ question: "what videos are doing well" }));
    expect(retrieveAskContextMock).toHaveBeenCalledWith(
      "what videos are doing well",
      expect.objectContaining({ campaignIds: undefined, campaignName: null }),
    );
  });

  it("IGNORES an explicitly posted campaignId the caller does not own", async () => {
    campaignFindManyMock.mockResolvedValue([{ id: "camp_mine", name: "Mine" }]);
    await POST(
      makeReq({ question: "top videos", campaignId: "camp_someone_elses" }),
    );
    expect(retrieveAskContextMock).toHaveBeenCalledWith(
      "top videos",
      expect.objectContaining({ campaignIds: undefined }),
    );
  });

  it("honours an explicitly posted campaignId the caller DOES own", async () => {
    campaignFindManyMock.mockResolvedValue([{ id: "camp_mine", name: "Mine" }]);
    await POST(makeReq({ question: "top videos", campaignId: "camp_mine" }));
    expect(retrieveAskContextMock).toHaveBeenCalledWith(
      "top videos",
      expect.objectContaining({ campaignIds: ["camp_mine"], campaignName: "Mine" }),
    );
  });

  it("resolves the niche NAME for the prompt's scope note", async () => {
    campaignFindManyMock.mockResolvedValue([]);
    // 2026-08-17: `resolveAskNiche` now reads the WHOLE niche table once with
    // `findMany` and resolves the requested id from that list, because the same
    // list is needed anyway to match a niche out of the question text. It no
    // longer calls `findUnique` at all, so mocking that has no effect.
    //
    // Two properties this preserves, both worth keeping asserted: an explicit
    // client `nicheId` still wins over anything parsed from the text, and the
    // id forwarded to retrieval is the one the DATABASE returned, never the raw
    // client value echoed back.
    nicheFindManyMock.mockResolvedValue([{ id: "n1", name: "Study" }]);
    await POST(makeReq({ question: "top videos", nicheId: "n1" }));
    expect(retrieveAskContextMock).toHaveBeenCalledWith(
      "top videos",
      expect.objectContaining({ nicheId: "n1", nicheName: "Study" }),
    );
  });
});

// ─── LINK-ONLY: a pasted link plus "what does this say" skips retrieval ─────
//
// Owner report 2026-08-20: one Instagram link and "can you give me the
// transcript of this video" returned SOURCES 8 — eight unrelated creator
// videos cited under a correct transcript, after a 23 second wait. The
// question text was embedded and pgvector-searched exactly as designed; a
// transcript request just carries no topical signal, so it matched generic
// talking-head videos on nothing.
//
// The load-bearing assertion in every case below is on
// `retrieveAskContextMock`: not "fewer citations came back", but that
// retrieval was NEVER ASKED. Asserting the citations alone would still pass if
// the embedding + pgvector query ran and its result was thrown away, which
// leaves the 23 seconds and the cost exactly where they were.
describe("POST /api/inspiration/ask — a reference skips retrieval", () => {
  const IG = "https://www.instagram.com/p/DcUI7_MSZJ0/";

  beforeEach(() => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockResolvedValue({
      citations: [citation],
      videoBlocks: ["[1] ..."],
      contextBlocks: ["[1] ..."],
    });
    trendAskQueryCreateMock.mockResolvedValue({ id: "q1", status: "pending" });
  });

  it("THE OWNER'S EXACT QUESTION performs zero retrieval and cites nothing", async () => {
    const res = await POST(
      makeReq({ question: `can you give me the transcript of this video ${IG}` }),
    );

    expect(res.status).toBe(200);
    expect(retrieveAskContextMock).not.toHaveBeenCalled();
    /**
     * ⚠️ THE CAMPAIGN LOOKUP IS NOT RETRIEVAL, AND THIS ASSERTION USED TO SAY
     * IT WAS. It read `expect(campaignFindManyMock).not.toHaveBeenCalled()`,
     * on the reasoning that the lookup's "only purpose is to narrow a
     * retrieval that is not happening". Its other purpose is the one that
     * matters to the creator: it is how the route learns WHICH DEAL they
     * named, and the worker's propose tool reads that value off the context.
     * Skipping it here meant *"add these to Phrasly <link>"* planned rows with
     * no deal — the third report of an uncategorized planner.
     *
     * What this block guards is that RETRIEVAL does not happen, and the line
     * above still says exactly that. A campaign lookup is one indexed query on
     * the caller's own rows; it narrows nothing here and cites nothing.
     */
    expect(campaignFindManyMock).toHaveBeenCalled();

    // Nothing unrelated is persisted or returned, so the Sources strip cannot
    // show a stranger's video. The worker fills it in once the pasted link
    // resolves — see worker/inspiration-ask.ts.
    expect(trendAskQueryCreateMock.mock.calls[0][0].data.citations).toEqual([]);
    expect((await res.json()).citations).toEqual([]);
  });

  it("tells the worker it was a link-only ask, and still sends it the link", async () => {
    await POST(
      makeReq({ question: `can you give me the transcript of this video ${IG}` }),
    );

    const job = askQueueAddMock.mock.calls[0][1];
    expect(job.linkOnly).toBe(true);
    expect(job.videoUrls).toEqual([IG]);
    // `corpusEmpty` means "retrieval ran and found nothing" — it must NOT fire
    // here, or the worker would thread the empty-corpus note and force the
    // web-capable tier for an ask whose evidence is already in hand.
    expect(job.corpusEmpty).toBeUndefined();
    expect(job.context.citations).toEqual([]);
    expect(job.context.videoBlocks).toEqual([]);
  });

  // ─── The time filter must not resurrect retrieval here ────────────────────
  // Ask-time parsing (lib/inspiration/ask-time.ts) gives a time phrase a real
  // `[start, end)` window and pushes it into the retrieval WHERE clause. On a
  // LINK-ONLY ask there is no retrieval to narrow, and there must not become
  // one: the evidence is the pasted transcript, and re-opening the pgvector
  // path to "filter it by date" would hand back the eight strangers this
  // describe block exists to keep out, just with fresher dates on them.
  //
  // "yesterday" is the deliberate choice. It is NOT in
  // CORPUS_REFERENCE_PATTERNS (unlike "this week", "lately" and "right now",
  // which VETO link-only and route to retrieval by their own pre-existing
  // rule), so it is a phrase that stays link-only AND resolves to a real
  // window — exactly the overlap where a leak could hide.
  it("a link-only ask carrying a TIME PHRASE still performs zero retrieval", async () => {
    const res = await POST(
      makeReq({
        question: `can you give me the transcript of this video from yesterday ${IG}`,
      }),
    );

    expect(res.status).toBe(200);
    expect(retrieveAskContextMock).not.toHaveBeenCalled();
    // The deal lookup still runs and still narrows nothing — see the note in
    // the first test of this block.
    expect(campaignFindManyMock).toHaveBeenCalled();
    expect(askQueueAddMock.mock.calls[0][1].linkOnly).toBe(true);
    expect((await res.json()).citations).toEqual([]);
  });

  /**
   * ⛔ THE FALLBACK LADDER MUST NEVER REACH A LINK-SCOPED ASK.
   *
   * lib/inspiration/ask-fallback.ts widens a retrieval that came up short:
   * deal → niche → other niches, and day → week → 2 weeks. If a creator points
   * at specific videos, widening the scope is precisely the defect #1439 fixed
   * — the strip of eight strangers. The structural guarantee is that the ladder
   * lives INSIDE `retrieveAskContext`, and a link-scoped ask never calls it; a
   * question naming everything the ladder responds to (a count, a deal, a
   * window) still performs zero retrieval and enqueues zero citations.
   */
  it("a link-scoped ask refuses to widen — no retrieval, so no ladder", async () => {
    campaignFindManyMock.mockResolvedValue([
      { id: "camp_phrasly", name: "Phrasly", masterCampaignId: null },
    ]);
    const res = await POST(
      makeReq({
        question: `add 7 videos to Phrasly from this week like this one ${IG}`,
      }),
    );

    expect(res.status).toBe(200);
    expect(retrieveAskContextMock).not.toHaveBeenCalled();
    const job = askQueueAddMock.mock.calls[0][1];
    expect(job.linkOnly).toBe(true);
    expect(job.context.citations).toEqual([]);
    /**
     * ⛳ AND THE DEAL SURVIVES, which is a different question from whether
     * retrieval ran. This assertion replaces
     * `expect(campaignFindManyMock).not.toHaveBeenCalled()` — an assertion that
     * pinned the defect rather than the invariant. The question above names
     * Phrasly and the creator owns Phrasly; a pasted link is a statement about
     * which VIDEOS to use, never about which deal the rows belong to. With the
     * lookup skipped, the worker's `propose_planner_rows` got no
     * `ctx.campaignName`, #1449's fallback had nothing to fall back to, and
     * seven rows landed under "uncategorized" — the third report.
     */
    expect(job.context.campaignName).toBe("Phrasly");
    // Nothing was retrieved and nothing was widened — the two flags a
    // downstream consumer reads to decide whether the corpus answered.
    expect(job.context.widened).toBe(false);
    expect(job.context.fallback).toBeUndefined();
  });

  it("a question with NO link is completely unchanged", async () => {
    await POST(makeReq({ question: "give me the transcript of this video" }));

    expect(retrieveAskContextMock).toHaveBeenCalledTimes(1);
    const job = askQueueAddMock.mock.calls[0][1];
    expect(job.linkOnly).toBeUndefined();
    expect(job.videoUrls).toBeUndefined();
    expect(job.context.citations).toEqual([citation]);
  });
});

// The link-only change moved WHERE grounding comes from. It must not move
// where a pasted link is FETCHED: `transcribeFromMedia`'s heavy path needs
// yt-dlp, which exists on the Railway worker and not on Vercel
// (lib/inspiration/ask-links.ts's module docblock, and lib/transcription.ts's
// same constraint for itself). The route may only TEXT-SCAN.
describe("the ask route never resolves a pasted link itself", () => {
  it("imports the text scanner and nothing that fetches or transcribes", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(
      new URL("../route.ts", import.meta.url),
      "utf8",
    );

    expect(source).toContain("extractVideoUrls");
    for (const workerOnly of [
      "resolveUserVideoLinks",
      "resolveUserVideoLinksWithBudget",
      "transcribeFromMedia",
      "transcribeFromUrlWithOutcome",
      "reserveDailyAsrBudget",
    ]) {
      expect(source).not.toContain(workerOnly);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// OWNER REPORT (2026-08-23, the SECOND time): *"i dont think the issue of
// referncing a specific video in the ripple agent and the corpus still
// sourcing from other videos is fixed — if I refernce one or a few videos only
// those videos should load, it shouldnt use and show other videos as sources"*
//
// The 2026-08-20 fix scoped retrieval only for an ALLOWLIST of read-the-clip
// verbs ("transcript", "summarise", "break this down") and let ANY
// comparative / freshness / corpus word veto the scope. Every other phrasing
// with a pasted link — "make me a script based on this", "thoughts on this?",
// a bare link — fell through to full corpus retrieval and cited eight
// strangers next to the referenced video. That default is the bug, not a
// safety margin.
//
// THE RULE NOW: a question that references specific videos is scoped to
// exactly those videos. No embedding, no pgvector, no other citations.
describe("POST /api/inspiration/ask — a referenced video is the ONLY source", () => {
  const IG = "https://www.instagram.com/p/DcUI7_MSZJ0/";
  const TT = "https://www.tiktok.com/@someone/video/7412345678901234567";

  beforeEach(() => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockResolvedValue({
      citations: [citation],
      videoBlocks: ["[1] ..."],
      contextBlocks: ["[1] ..."],
    });
    trendAskQueryCreateMock.mockResolvedValue({ id: "q1", status: "pending" });
  });

  // The phrasing the owner actually uses. It carries no allowlisted verb, so
  // the old rule retrieved the whole corpus behind it.
  it("a non-transcript ask about a pasted video retrieves nothing", async () => {
    const res = await POST(
      makeReq({ question: `make me a script based on this video ${IG}` }),
    );

    expect(res.status).toBe(200);
    expect(retrieveAskContextMock).not.toHaveBeenCalled();
    expect(trendAskQueryCreateMock.mock.calls[0][0].data.citations).toEqual([]);
    expect((await res.json()).citations).toEqual([]);
    expect(askQueueAddMock.mock.calls[0][1].linkOnly).toBe(true);
  });

  it("a COMPARATIVE word no longer re-opens the corpus", async () => {
    const res = await POST(
      makeReq({ question: `how does this compare to what's trending ${IG}` }),
    );

    expect(res.status).toBe(200);
    expect(retrieveAskContextMock).not.toHaveBeenCalled();
    expect((await res.json()).citations).toEqual([]);
  });

  it("a bare link is a reference, not an ambiguous question", async () => {
    await POST(makeReq({ question: `thoughts on this? ${IG}` }));

    expect(retrieveAskContextMock).not.toHaveBeenCalled();
    expect(askQueueAddMock.mock.calls[0][1].linkOnly).toBe(true);
  });

  // "one or a FEW videos" — all of them, none besides.
  it("SEVERAL references scope to all of them and nothing else", async () => {
    const res = await POST(
      makeReq({ question: `compare the hooks in ${IG} and ${TT}` }),
    );

    expect(retrieveAskContextMock).not.toHaveBeenCalled();
    const job = askQueueAddMock.mock.calls[0][1];
    expect(job.videoUrls).toEqual([IG, TT]);
    expect(job.linkOnly).toBe(true);
    expect((await res.json()).citations).toEqual([]);
  });

  // The main path must not be broken to fix the referenced one.
  it("a question with NO reference still gets normal corpus retrieval", async () => {
    const res = await POST(makeReq({ question: "what hooks are trending?" }));

    expect(retrieveAskContextMock).toHaveBeenCalledTimes(1);
    const job = askQueueAddMock.mock.calls[0][1];
    expect(job.linkOnly).toBeUndefined();
    expect(job.videoUrls).toBeUndefined();
    expect((await res.json()).citations).toEqual([citation]);
  });
});
