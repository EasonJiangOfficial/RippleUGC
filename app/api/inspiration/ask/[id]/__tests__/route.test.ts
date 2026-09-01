import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireProUserMock, findUniqueMock, deleteMock } = vi.hoisted(() => ({
  requireProUserMock: vi.fn(),
  findUniqueMock: vi.fn(),
  deleteMock: vi.fn(),
}));

// ⚠️ 2026-08-31 — the route moved to `requireResearchAgentUser` (MAX / ADMIN
// / trial). Owner: PRO gets the inspiration page but not the ripple agent.
vi.mock("@/lib/plan", () => ({ requireResearchAgentUser: requireProUserMock }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendAskQuery: {
      findUnique: findUniqueMock,
      delete: deleteMock,
    },
  },
}));

import { GET, DELETE } from "@/app/api/inspiration/ask/[id]/route";

function makeReq(method: "GET" | "DELETE" = "GET"): NextRequest {
  return new NextRequest("http://localhost/api/inspiration/ask/q1", { method });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
});

const videoCitation = {
  kind: "video",
  index: 1,
  trendVideoId: "v1",
  postUrl: "https://t/1",
  platform: "TIKTOK",
  creatorHandle: "alice",
  hook: "Did you know?",
  format: "POV hook",
  thumbnailUrl: null,
  viewCount: 100,
  likeCount: 10,
  source: "TREND_VIDEO",
};

describe("GET /api/inspiration/ask/[id]", () => {
  it("returns the row's status + answer for the owner (done)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "What hooks work?",
      answer: "Question hooks work well [1].",
      status: "done",
      createdAt: new Date(),
      citations: null,
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("done");
    expect(body.answer).toContain("[1]");
  });

  it("returns a pending status while the worker is still answering", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "Q",
      answer: null,
      status: "pending",
      createdAt: new Date(),
      citations: [videoCitation],
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("pending");
    expect(body.answer).toBeNull();
  });

  it("returns the persisted citations when present", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "What hooks work?",
      answer: "Hooks like this one work well [1].",
      status: "done",
      createdAt: new Date(),
      citations: [videoCitation],
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.citations).toEqual([videoCitation]);
  });

  it("returns an empty citations array (not null, no crash) for a legacy row predating the column", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "What hooks work?",
      answer: "Hooks like [1] and [2] work well.",
      status: "done",
      createdAt: new Date(),
      citations: null,
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.citations).toEqual([]);
    expect(Array.isArray(body.citations)).toBe(true);
  });

  it("selects the citations column so the poll response can include it (regression guard)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "Q",
      answer: "A",
      status: "done",
      createdAt: new Date(),
      citations: [videoCitation],
    });

    await GET(makeReq(), params("q1"));
    const call = findUniqueMock.mock.calls[0][0];
    expect(call.select.citations).toBe(true);
  });

  it("drops malformed citation entries instead of crashing (untrusted Json column)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "Q",
      answer: "A [1].",
      status: "done",
      createdAt: new Date(),
      // A hand-edited/corrupt row: a junk object with no kind/index, and a
      // primitive that isn't an object at all.
      citations: [videoCitation, { junk: true }, "not-a-citation", 42],
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.citations).toEqual([videoCitation]);
  });

  it("returns [] (not a crash) when the citations column is a totally wrong shape (e.g. a string)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "Q",
      answer: "A",
      status: "done",
      createdAt: new Date(),
      citations: "corrupted",
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.citations).toEqual([]);
  });

  it("returns 404 when the row belongs to a different user (owner-only) — citations never leak cross-user", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "someone-else",
      question: "Q",
      answer: "secret",
      status: "done",
      createdAt: new Date(),
      citations: [videoCitation],
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.citations).toBeUndefined();
  });

  it("returns 404 when the row does not exist", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue(null);
    const res = await GET(makeReq(), params("missing"));
    expect(res.status).toBe(404);
  });

  it("returns the plan error for a non-Pro user", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(403);
    expect(findUniqueMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/inspiration/ask/[id]", () => {
  it("deletes the row and returns { ok: true } for the owner", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({ userId: "u1" });
    deleteMock.mockResolvedValue({});

    const res = await DELETE(makeReq("DELETE"), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(deleteMock).toHaveBeenCalledWith({ where: { id: "q1" } });
  });

  it("returns 404 when the row belongs to a different user (ownership check)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    // Row belongs to someone-else — ownership mismatch.
    findUniqueMock.mockResolvedValue({ userId: "someone-else" });

    const res = await DELETE(makeReq("DELETE"), params("q1"));
    expect(res.status).toBe(404);
    // Must NOT delete if ownership fails.
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the row does not exist", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue(null);

    const res = await DELETE(makeReq("DELETE"), params("missing"));
    expect(res.status).toBe(404);
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-Pro user", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });

    const res = await DELETE(makeReq("DELETE"), params("q1"));
    expect(res.status).toBe(403);
    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });
});
