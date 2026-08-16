import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireProUserMock, searchTrendVideosMock, MissingOpenAIKeyError } =
  vi.hoisted(() => {
    class MissingOpenAIKeyError extends Error {
      constructor() {
        super("missing key");
        this.name = "MissingOpenAIKeyError";
      }
    }
    return {
      requireProUserMock: vi.fn(),
      searchTrendVideosMock: vi.fn(),
      MissingOpenAIKeyError,
    };
  });

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/inspiration/search", () => ({
  searchTrendVideos: searchTrendVideosMock,
  MissingOpenAIKeyError,
}));

import { POST } from "@/app/api/inspiration/search/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/inspiration/search", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/inspiration/search", () => {
  it("returns search results for a Pro user (happy path)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    searchTrendVideosMock.mockResolvedValue([
      { id: "v1", similarity: 0.9, postUrl: "https://t/1" },
    ]);

    const res = await POST(makeReq({ query: "best hooks" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results).toHaveLength(1);
    expect(searchTrendVideosMock).toHaveBeenCalledWith("best hooks", {
      nicheId: undefined,
      platform: undefined,
      recencyDays: undefined,
      limit: undefined,
    });
  });

  it("forwards filters to the search service", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    searchTrendVideosMock.mockResolvedValue([]);
    await POST(
      makeReq({
        query: "x",
        nicheId: "n1",
        platform: "TIKTOK",
        recencyDays: 7,
        limit: 5,
      }),
    );
    expect(searchTrendVideosMock).toHaveBeenCalledWith("x", {
      nicheId: "n1",
      platform: "TIKTOK",
      recencyDays: 7,
      limit: 5,
    });
  });

  it("returns 403 for a non-Pro user (error path)", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await POST(makeReq({ query: "hooks" }));
    expect(res.status).toBe(403);
    expect(searchTrendVideosMock).not.toHaveBeenCalled();
  });

  it("returns 400 when the query is missing", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await POST(makeReq({ nicheId: "n1" }));
    expect(res.status).toBe(400);
    expect(searchTrendVideosMock).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid JSON body", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const badReq = new NextRequest("http://localhost/api/inspiration/search", {
      method: "POST",
      body: "not json",
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(badReq);
    expect(res.status).toBe(400);
  });

  it("returns 503 when OpenAI is not configured", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    searchTrendVideosMock.mockRejectedValue(new MissingOpenAIKeyError());
    const res = await POST(makeReq({ query: "hooks" }));
    expect(res.status).toBe(503);
  });

  it("returns 500 when the search service throws unexpectedly", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    searchTrendVideosMock.mockRejectedValue(new Error("db down"));
    const res = await POST(makeReq({ query: "hooks" }));
    expect(res.status).toBe(500);
  });
});
