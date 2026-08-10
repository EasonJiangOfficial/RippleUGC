/**
 * Tests for GET+POST /api/org/members/[creatorId]/progress-log — the leader/
 * manager-facing surface of the daily progress logger.
 *
 * Contract (no IDOR):
 *  - reject a missing/invalid/duplicated orgKind BEFORE auth or queries (400);
 *  - guard errors propagate; NO queries run;
 *  - the membership lookup is ALWAYS (session org, path creatorId) → 404 when
 *    the member isn't on THIS org's roster, before any read/write;
 *  - GET: ordering (entryDate desc, createdAt desc); cross-org isolation;
 *  - POST: 400 empty/too-long body; 400 future entryDate; ALWAYS creates
 *    (never upserts — two same-day posts leave two rows); authorUserId is
 *    stamped as the SESSION user (org.userId), never org.brandId.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findUnique: vi.fn() },
  progressLogEntry: { findMany: vi.fn(), create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, POST } from "@/app/api/org/members/[creatorId]/progress-log/route";

function stubOrg(over: Partial<{ userId: string; brandId: string }> = {}) {
  mockRequireOrgSession.mockResolvedValue({
    userId: over.userId ?? "leader-1",
    brandId: over.brandId ?? "org-A",
    teamRole: "OWNER" as const,
    error: null,
  });
}

function getReq(query = "?orgKind=brand"): NextRequest {
  return new NextRequest(
    `http://localhost/api/org/members/creator-1/progress-log${query}`,
  );
}
function postReq(body: unknown, query = "?orgKind=brand"): NextRequest {
  return new NextRequest(
    `http://localhost/api/org/members/creator-1/progress-log${query}`,
    {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}
const params = (creatorId = "creator-1") => ({
  params: Promise.resolve({ creatorId }),
});

function row(over: Record<string, unknown> = {}) {
  return {
    id: "e1",
    authorRole: "MEMBER",
    authorUserId: "creator-1",
    entryDate: new Date("2026-07-22T00:00:00.000Z"),
    body: "Posted a reel today",
    createdAt: new Date("2026-07-22T09:00:00.000Z"),
    updatedAt: new Date("2026-07-22T09:00:00.000Z"),
    author: { name: "Casey Creator" },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
  mockPrisma.progressLogEntry.findMany.mockResolvedValue([]);
  mockPrisma.progressLogEntry.create.mockResolvedValue(row());
});

describe("GET /api/org/members/[creatorId]/progress-log · orgKind + auth", () => {
  it.each(["", "?orgKind=other", "?orgKind=brand&orgKind=community"])(
    "rejects a missing/invalid orgKind (%s) before auth or queries",
    async (query) => {
      const res = await GET(getReq(query), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    },
  );

  it("propagates the guard error and runs NO queries", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "x" }, { status: 401 }),
    });
    const res = await GET(getReq(), params());
    expect(res.status).toBe(401);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("404s when the creator is NOT on the session org's roster", async () => {
    stubOrg();
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(getReq(), params("creator-of-org-B"));
    expect(res.status).toBe(404);
    expect(mockPrisma.progressLogEntry.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/org/members/[creatorId]/progress-log · reads", () => {
  it("returns an empty list for a member with no entries", async () => {
    stubOrg();
    const res = await GET(getReq(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entries: [] });
  });

  it("orders by entryDate desc, createdAt desc and scopes by (session org, path creatorId)", async () => {
    stubOrg();
    mockPrisma.progressLogEntry.findMany.mockResolvedValue([row()]);
    const res = await GET(getReq(), params());
    expect(res.status).toBe(200);

    const call = mockPrisma.progressLogEntry.findMany.mock.calls[0][0];
    expect(call.where).toEqual({ brandId: "org-A", creatorId: "creator-1" });
    expect(call.orderBy).toEqual([
      { entryDate: "desc" },
      { createdAt: "desc" },
    ]);
    expect(call.take).toBe(50);

    const body = await res.json();
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({
      id: "e1",
      authorRole: "MEMBER",
      authorName: "Casey Creator",
      body: "Posted a reel today",
    });
  });

  it("enforces cross-org isolation — org A's request never returns org B's rows for a same-named creator", async () => {
    stubOrg({ brandId: "org-A" });
    await GET(getReq(), params("shared-creator-id"));
    expect(mockPrisma.progressLogEntry.findMany.mock.calls[0][0].where).toEqual(
      { brandId: "org-A", creatorId: "shared-creator-id" },
    );

    vi.clearAllMocks();
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-2" });
    stubOrg({ brandId: "org-B" });
    await GET(getReq(), params("shared-creator-id"));
    expect(mockPrisma.progressLogEntry.findMany.mock.calls[0][0].where).toEqual(
      { brandId: "org-B", creatorId: "shared-creator-id" },
    );
  });

  it("applies a custom limit and a before cursor", async () => {
    stubOrg();
    const res = await GET(getReq("?orgKind=brand&limit=10&before=e5"), params());
    expect(res.status).toBe(200);
    const call = mockPrisma.progressLogEntry.findMany.mock.calls[0][0];
    expect(call.take).toBe(10);
    expect(call.cursor).toEqual({ id: "e5" });
    expect(call.skip).toBe(1);
  });
});

describe("POST /api/org/members/[creatorId]/progress-log · orgKind + auth", () => {
  it("rejects a missing orgKind before auth or queries", async () => {
    const res = await POST(postReq({ body: "hi" }, ""), params());
    expect(res.status).toBe(400);
    expect(mockRequireOrgSession).not.toHaveBeenCalled();
  });

  it("propagates the guard error and runs NO queries", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "x" }, { status: 401 }),
    });
    const res = await POST(postReq({ body: "hi" }), params());
    expect(res.status).toBe(401);
    expect(mockPrisma.progressLogEntry.create).not.toHaveBeenCalled();
  });

  it("404s when the creator is NOT on the session org's roster", async () => {
    stubOrg();
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await POST(postReq({ body: "hi" }), params("creator-of-org-B"));
    expect(res.status).toBe(404);
    expect(mockPrisma.progressLogEntry.create).not.toHaveBeenCalled();
  });
});

describe("POST /api/org/members/[creatorId]/progress-log · validation", () => {
  it("rejects an empty body with 400", async () => {
    stubOrg();
    const res = await POST(postReq({ body: "   " }), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.progressLogEntry.create).not.toHaveBeenCalled();
  });

  it("rejects a body over the max length with 400", async () => {
    stubOrg();
    const res = await POST(
      postReq({ body: "x".repeat(2001) }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.progressLogEntry.create).not.toHaveBeenCalled();
  });

  it("rejects a future entryDate with 400", async () => {
    stubOrg();
    const res = await POST(
      postReq({ body: "note", entryDate: "2099-01-01" }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.progressLogEntry.create).not.toHaveBeenCalled();
  });
});

describe("POST /api/org/members/[creatorId]/progress-log · writes", () => {
  it("creates a LEADER entry stamped with the SESSION user's id, never brandId", async () => {
    stubOrg({ userId: "manager-7", brandId: "org-A" });
    mockPrisma.progressLogEntry.create.mockResolvedValue(
      row({ authorRole: "LEADER", authorUserId: "manager-7", author: { name: "Mgr Seven" } }),
    );
    const res = await POST(postReq({ body: "Great check-in today" }), params());
    expect(res.status).toBe(201);

    const create = mockPrisma.progressLogEntry.create.mock.calls[0][0];
    expect(create.data).toMatchObject({
      brandId: "org-A",
      creatorId: "creator-1",
      authorRole: "LEADER",
      authorUserId: "manager-7", // the real signed-in person, NOT org.brandId
      body: "Great check-in today",
    });
    expect(create.data.authorUserId).not.toBe("org-A");
    // Owner, 2026-08-10: "notes on brand or community side should not be
    // visible to the creator." This composer IS the brand/community side, so
    // it must set the column explicitly — relying on the SHARED default is
    // exactly how the note ended up on the student's own dashboard.
    expect(create.data.visibility).toBe("PRIVATE");

    const body = await res.json();
    expect(body.entry.authorRole).toBe("LEADER");
    expect(body.entry.editable).toBe(true);
  });

  it("ALWAYS creates — two same-day posts leave two rows, never an upsert", async () => {
    stubOrg();
    await POST(postReq({ body: "First check-in" }), params());
    await POST(postReq({ body: "Second check-in, same day" }), params());
    expect(mockPrisma.progressLogEntry.create).toHaveBeenCalledTimes(2);
  });

  it("accepts an explicit past entryDate (leader backdating)", async () => {
    stubOrg();
    const res = await POST(
      postReq({ body: "Backdated note", entryDate: "2026-07-01" }),
      params(),
    );
    expect(res.status).toBe(201);
    const create = mockPrisma.progressLogEntry.create.mock.calls[0][0];
    expect(create.data.entryDate.toISOString()).toBe(
      "2026-07-01T00:00:00.000Z",
    );
  });
});
