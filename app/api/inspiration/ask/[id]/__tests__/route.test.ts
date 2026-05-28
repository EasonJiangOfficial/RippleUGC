import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireMaxUserMock, findUniqueMock } = vi.hoisted(() => ({
  requireMaxUserMock: vi.fn(),
  findUniqueMock: vi.fn(),
}));

vi.mock("@/lib/plan", () => ({ requireMaxUser: requireMaxUserMock }));
vi.mock("@/lib/prisma", () => ({
  prisma: { trendAskQuery: { findUnique: findUniqueMock } },
}));

import { GET } from "@/app/api/inspiration/ask/[id]/route";

function makeReq(): NextRequest {
  return new NextRequest("http://localhost/api/inspiration/ask/q1");
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/inspiration/ask/[id]", () => {
  it("returns the row's status + answer for the owner (done)", async () => {
    requireMaxUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "What hooks work?",
      answer: "Question hooks work well [1].",
      status: "done",
      createdAt: new Date(),
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("done");
    expect(body.answer).toContain("[1]");
  });

  it("returns a pending status while the worker is still answering", async () => {
    requireMaxUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "u1",
      question: "Q",
      answer: null,
      status: "pending",
      createdAt: new Date(),
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("pending");
    expect(body.answer).toBeNull();
  });

  it("returns 404 when the row belongs to a different user (owner-only)", async () => {
    requireMaxUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue({
      id: "q1",
      userId: "someone-else",
      question: "Q",
      answer: "secret",
      status: "done",
      createdAt: new Date(),
    });

    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(404);
  });

  it("returns 404 when the row does not exist", async () => {
    requireMaxUserMock.mockResolvedValue({ userId: "u1", error: null });
    findUniqueMock.mockResolvedValue(null);
    const res = await GET(makeReq(), params("missing"));
    expect(res.status).toBe(404);
  });

  it("returns the plan error for a non-Pro user", async () => {
    requireMaxUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await GET(makeReq(), params("q1"));
    expect(res.status).toBe(403);
    expect(findUniqueMock).not.toHaveBeenCalled();
  });
});
