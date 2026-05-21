import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  askInspirationMock,
  hasAnthropicKeyMock,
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
    askInspirationMock: vi.fn(),
    hasAnthropicKeyMock: vi.fn(),
    MissingOpenAIKeyError,
  };
});

vi.mock("@/lib/plan", () => ({ requireProUser: requireProUserMock }));
vi.mock("@/lib/inspiration/ask", () => ({ askInspiration: askInspirationMock }));
vi.mock("@/lib/inspiration/anthropic", () => ({
  hasAnthropicKey: hasAnthropicKeyMock,
}));
vi.mock("@/lib/inspiration/search", () => ({ MissingOpenAIKeyError }));

import { POST } from "@/app/api/inspiration/ask/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/inspiration/ask", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  hasAnthropicKeyMock.mockReturnValue(true);
});

describe("POST /api/inspiration/ask", () => {
  it("returns a grounded answer with citations (happy path)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    askInspirationMock.mockResolvedValue({
      answer: "Hooks that ask a question work well [1].",
      citations: [
        {
          index: 1,
          trendVideoId: "v1",
          postUrl: "https://t/1",
          platform: "TIKTOK",
          creatorHandle: "alice",
          hook: "Did you know?",
          format: "POV hook",
        },
      ],
      noResults: false,
    });

    const res = await POST(makeReq({ question: "What hooks work best?" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.answer).toContain("[1]");
    expect(body.citations).toHaveLength(1);
    expect(body.noResults).toBe(false);
  });

  it("returns 403 for a non-Pro user (error path)", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await POST(makeReq({ question: "What works?" }));
    expect(res.status).toBe(403);
    expect(askInspirationMock).not.toHaveBeenCalled();
  });

  it("returns 400 when the question is too short", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await POST(makeReq({ question: "a" }));
    expect(res.status).toBe(400);
    expect(askInspirationMock).not.toHaveBeenCalled();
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

  it("returns 503 when Anthropic is not configured", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    hasAnthropicKeyMock.mockReturnValue(false);
    const res = await POST(makeReq({ question: "What hooks work?" }));
    expect(res.status).toBe(503);
    expect(askInspirationMock).not.toHaveBeenCalled();
  });

  it("returns 503 when OpenAI embeddings are unavailable", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    askInspirationMock.mockRejectedValue(new MissingOpenAIKeyError());
    const res = await POST(makeReq({ question: "What hooks work?" }));
    expect(res.status).toBe(503);
  });

  it("returns 500 when the ask service throws unexpectedly", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    askInspirationMock.mockRejectedValue(new Error("claude exploded"));
    const res = await POST(makeReq({ question: "What hooks work?" }));
    expect(res.status).toBe(500);
  });
});
