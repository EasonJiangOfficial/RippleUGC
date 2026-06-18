/**
 * Integration tests for GET /api/creator/inquiries — the session creator's
 * marketplace inbox.
 *
 * Pinned:
 *  - requireSession error passes straight through (no DB read).
 *  - The ?status= filter is parsed: a VALID status narrows the read; an INVALID
 *    one is ignored (treated as the default {NEW,READ}).
 *  - The list is creator-scoped to the SESSION userId (no caller-supplied id).
 *  - The response is { inquiries } and never carries a sourceIpHash.
 *
 * Only `@/lib/session` (the guard) and `@/lib/prisma` (the data boundary) are
 * mocked; the REAL listCreatorInquiries + isInquiryStatus run over the mocked
 * prisma so the where/select/orderBy contract is exercised end-to-end.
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
  creatorInquiry: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/creator/inquiries/route";

const sessionOk = { session: {}, userId: "creator-1", error: null };

function dbRow(over: Record<string, unknown> = {}) {
  return {
    id: "inq-1",
    fromName: "Jane",
    fromEmail: "jane@brand.com",
    fromBrand: "Acme",
    message: "Hello there, let us work together.",
    status: "NEW",
    createdAt: new Date("2026-06-01T12:00:00Z"),
    ...over,
  };
}

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/creator/inquiries${qs}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue(sessionOk);
  mockPrisma.creatorInquiry.findMany.mockResolvedValue([dbRow()]);
});

describe("GET /api/creator/inquiries · auth", () => {
  it("passes the guard's error response through and never reads the DB", async () => {
    const unauth = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: unauth,
    });
    const res = await GET(req());
    expect(res).toBe(unauth);
    expect(mockPrisma.creatorInquiry.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/creator/inquiries · scoping + status filter", () => {
  it("scopes the read to the SESSION userId (not a client-supplied id)", async () => {
    await GET(req());
    const where = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].where;
    expect(where.creatorId).toBe("creator-1");
  });

  it("defaults to the active set {in:[NEW,READ]} when no status is given", async () => {
    await GET(req());
    const where = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ["NEW", "READ"] });
  });

  it("narrows to a valid explicit status", async () => {
    await GET(req("?status=ARCHIVED"));
    const where = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].where;
    expect(where.status).toBe("ARCHIVED");
  });

  it("ignores an INVALID status (falls back to the default active set)", async () => {
    await GET(req("?status=BOGUS"));
    const where = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ["NEW", "READ"] });
  });

  it("ignores a lowercased valid-looking status (case-sensitive guard)", async () => {
    await GET(req("?status=archived"));
    const where = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ["NEW", "READ"] });
  });
});

describe("GET /api/creator/inquiries · payload", () => {
  it("returns { inquiries } with ISO dates and no sourceIpHash", async () => {
    mockPrisma.creatorInquiry.findMany.mockResolvedValue([
      dbRow({ sourceIpHash: "leaky-hash" }),
    ]);
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(Array.isArray(body.inquiries)).toBe(true);
    expect(body.inquiries[0].createdAt).toBe("2026-06-01T12:00:00.000Z");
    expect(body.inquiries[0]).not.toHaveProperty("sourceIpHash");
    expect(JSON.stringify(body)).not.toContain("leaky-hash");
  });

  it("returns an empty list when the creator has no inquiries", async () => {
    mockPrisma.creatorInquiry.findMany.mockResolvedValue([]);
    const res = await GET(req());
    const body = await res.json();
    expect(body).toEqual({ inquiries: [] });
  });
});
