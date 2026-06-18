/**
 * Integration tests for PATCH /api/creator/inquiries/[id] — update one
 * inquiry's status (NEW/READ/ARCHIVED/SPAM).
 *
 * Pinned:
 *  - requireSession error passes straight through (no write).
 *  - Malformed JSON → 400.
 *  - A missing / non-string / invalid status → 400 (before any write).
 *  - The write is creator-scoped via updateMany where {id, creatorId} (IDOR
 *    guard); a no-match (updateInquiryStatus → false) → 404; a match → {ok:true}.
 *
 * Only `@/lib/session` + `@/lib/prisma` are mocked; the REAL updateInquiryStatus
 * + isInquiryStatus run over the mocked prisma so the ownership-scoped where is
 * verified on the real path.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { NextResponse } from "next/server";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  creatorInquiry: { updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH } from "@/app/api/creator/inquiries/[id]/route";

const sessionOk = { session: {}, userId: "creator-1", error: null };

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/creator/inquiries/inq-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const params = (id = "inq-1") => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue(sessionOk);
  mockPrisma.creatorInquiry.updateMany.mockResolvedValue({ count: 1 });
});

describe("PATCH /api/creator/inquiries/[id] · auth", () => {
  it("passes the guard's error response through and never writes", async () => {
    const unauth = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: unauth,
    });
    const res = await PATCH(patchReq({ status: "READ" }), params());
    expect(res).toBe(unauth);
    expect(mockPrisma.creatorInquiry.updateMany).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/creator/inquiries/[id] · body validation", () => {
  it("400s on malformed JSON", async () => {
    const res = await PATCH(patchReq("{not json"), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorInquiry.updateMany).not.toHaveBeenCalled();
  });

  it("400s when status is missing", async () => {
    const res = await PATCH(patchReq({}), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorInquiry.updateMany).not.toHaveBeenCalled();
  });

  it("400s when status is not a string", async () => {
    const res = await PATCH(patchReq({ status: 123 }), params());
    expect(res.status).toBe(400);
  });

  it("400s when status is an invalid value", async () => {
    const res = await PATCH(patchReq({ status: "BOGUS" }), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorInquiry.updateMany).not.toHaveBeenCalled();
  });

  it("400s on a lowercased valid-looking status (case-sensitive)", async () => {
    const res = await PATCH(patchReq({ status: "read" }), params());
    expect(res.status).toBe(400);
  });
});

describe("PATCH /api/creator/inquiries/[id] · ownership-scoped write", () => {
  it("scopes the updateMany to {id, creatorId} (IDOR guard) and returns {ok:true} on match", async () => {
    mockPrisma.creatorInquiry.updateMany.mockResolvedValue({ count: 1 });
    const res = await PATCH(patchReq({ status: "READ" }), params("inq-7"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true });
    const args = mockPrisma.creatorInquiry.updateMany.mock.calls[0][0];
    expect(args.where).toEqual({ id: "inq-7", creatorId: "creator-1" });
    expect(args.data).toEqual({ status: "READ" });
  });

  it("404s when nothing matched (wrong owner / missing id → count 0)", async () => {
    mockPrisma.creatorInquiry.updateMany.mockResolvedValue({ count: 0 });
    const res = await PATCH(patchReq({ status: "READ" }), params("inq-x"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBeTruthy();
  });

  it.each(["NEW", "READ", "ARCHIVED", "SPAM"])(
    "accepts the valid status %s",
    async (status) => {
      const res = await PATCH(patchReq({ status }), params());
      expect(res.status).toBe(200);
      const args = mockPrisma.creatorInquiry.updateMany.mock.calls[0][0];
      expect(args.data).toEqual({ status });
    },
  );
});
