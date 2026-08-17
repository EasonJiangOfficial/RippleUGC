import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  retrieveAskContextMock,
  askQueueAddMock,
  trendAskQueryCreateMock,
  trendAskQueryFindManyMock,
  campaignFindManyMock,
  nicheFindUniqueMock,
  nicheFindManyMock,
  userFindUniqueMock,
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
    retrieveAskContextMock: vi.fn(),
    askQueueAddMock: vi.fn(),
    trendAskQueryCreateMock: vi.fn(),
    trendAskQueryFindManyMock: vi.fn(),
    campaignFindManyMock: vi.fn(),
    nicheFindUniqueMock: vi.fn(),
    nicheFindManyMock: vi.fn(),
    userFindUniqueMock: vi.fn(),
    MissingOpenAIKeyError,
  };
});

// Mutable feature-flag mock — tests flip INSPIRATION_ASK_DISABLED per case
// instead of reading the real (hardcoded true) export, matching the
// worker/inspiration-ask.test.ts pattern.
const featureFlags = vi.hoisted(() => ({ INSPIRATION_ASK_DISABLED: false }));
vi.mock("@/lib/feature-flags", () => featureFlags);

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendAskQuery: {
      create: trendAskQueryCreateMock,
      findMany: trendAskQueryFindManyMock,
    },
    // 2026-07-29: the route now resolves the campaign a question names, so it
    // can scope retrieval to the creators actually attached to that campaign.
    campaign: { findMany: campaignFindManyMock },
    // 2026-08-17: the route now also lists niches to resolve one from the
    // QUESTION TEXT (matchAskNiche). Without findMany the route throws and
    // every test in this file 500s — which is exactly how it was found.
    niche: { findUnique: nicheFindUniqueMock, findMany: nicheFindManyMock },
    // 2026-08-16: the route re-reads the caller's entitlement columns to
    // decide FULL vs LIMITED agent depth. Admission is still
    // requireSoftwareFeatureUser (LITE included) — this only chooses how deep
    // the retrieval goes and whether pasted links are transcribed.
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
  // Default: no niches on the account, so no niche is resolved from the text.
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
   * ═══ LITE CAN LOOK. PRO/MAX CAN ACT. ═══════════════════════════════════════
   * Owner, 2026-08-16: the full Ripple agent is PRO/MAX; LITE keeps the
   * inspiration library and a LIMITED agent. Admission is unchanged
   * (`requireSoftwareFeatureUser` still admits LITE — a LITE creator is not
   * refused), so the whole tier difference lives in these two behaviours, and
   * they are the part with revenue attached.
   */
  describe("agent tier: LIMITED (a paying LITE subscriber)", () => {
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
      // NOTE: renamed from requireMaxUserMock when the PRO/MAX parity lane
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
