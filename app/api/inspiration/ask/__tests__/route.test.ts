import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  retrieveAskContextMock,
  askQueueAddMock,
  trendAskQueryCreateMock,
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
    MissingOpenAIKeyError,
  };
});

vi.mock("@/lib/plan", () => ({ requireProUser: requireProUserMock }));
vi.mock("@/lib/prisma", () => ({
  prisma: { trendAskQuery: { create: trendAskQueryCreateMock } },
}));
vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: { add: askQueueAddMock },
}));
vi.mock("@/lib/inspiration/ask", () => ({
  retrieveAskContext: retrieveAskContextMock,
  ASK_NO_RESULTS_ANSWER: "no data answer",
}));
vi.mock("@/lib/inspiration/search", () => ({ MissingOpenAIKeyError }));
// Audit P0-6: the route now applies a per-user rate limit. Stub it to always
// allow so these tests exercise the route logic, not the limiter.
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
}));

import { POST } from "@/app/api/inspiration/ask/route";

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

    // Pending row created, then a job enqueued carrying the context.
    expect(trendAskQueryCreateMock).toHaveBeenCalledWith({
      data: { userId: "u1", question: "What hooks work best?", status: "pending" },
    });
    expect(askQueueAddMock).toHaveBeenCalledTimes(1);
    const [, jobData] = askQueueAddMock.mock.calls[0];
    expect(jobData.askQueryId).toBe("q1");
    expect(jobData.question).toBe("What hooks work best?");
    expect(jobData.context.videoBlocks).toHaveLength(1);
  });

  it("resolves the row immediately with no job when retrieval finds nothing", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    retrieveAskContextMock.mockResolvedValue({ citations: [], videoBlocks: [] });
    trendAskQueryCreateMock.mockResolvedValue({ id: "q2", status: "done" });

    const res = await POST(makeReq({ question: "What hooks work best?" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("done");
    expect(body.citations).toEqual([]);
    // No worker job — the "no data" answer is written synchronously.
    expect(askQueueAddMock).not.toHaveBeenCalled();
    expect(trendAskQueryCreateMock).toHaveBeenCalledWith({
      data: {
        userId: "u1",
        question: "What hooks work best?",
        answer: "no data answer",
        status: "done",
      },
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
});
