/**
 * Tests for DELETE /api/org/members/[creatorId]/progress-log/[entryId] — the
 * leader/manager MODERATION delete. A leader may delete ANY entry in their
 * org (including a member-authored one), mirroring the trust level
 * requireOrgSession already grants leaders/managers over tracker fields.
 *
 * Contract (no IDOR):
 *  - reject a missing/invalid orgKind BEFORE auth or queries (400);
 *  - guard errors propagate; NO queries run;
 *  - 404 on a cross-org id (indistinguishable from nonexistent — same as the
 *    status/tracker precedent), NOT a special idempotent-404 case;
 *  - 200 on an own-org id, member-authored entry included (moderation path).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  progressLogEntry: { findFirst: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { DELETE } from "@/app/api/org/members/[creatorId]/progress-log/[entryId]/route";

function stubOrg() {
  mockRequireOrgSession.mockResolvedValue({
    userId: "leader-1",
    brandId: "org-A",
    teamRole: "OWNER" as const,
    error: null,
  });
}

function req(query = "?orgKind=brand"): NextRequest {
  return new NextRequest(
    `http://localhost/api/org/members/creator-1/progress-log/e1${query}`,
    { method: "DELETE" },
  );
}
const params = (entryId = "e1", creatorId = "creator-1") => ({
  params: Promise.resolve({ creatorId, entryId }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.progressLogEntry.findFirst.mockResolvedValue({
    id: "e1",
    authorRole: "MEMBER",
  });
  mockPrisma.progressLogEntry.delete.mockResolvedValue({ id: "e1" });
});

describe("DELETE /api/org/members/[creatorId]/progress-log/[entryId] · orgKind + auth", () => {
  it.each(["", "?orgKind=other"])(
    "rejects a missing/invalid orgKind (%s) before auth or queries",
    async (query) => {
      const res = await DELETE(req(query), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.progressLogEntry.findFirst).not.toHaveBeenCalled();
    },
  );

  it("propagates the guard error and runs NO queries", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "x" }, { status: 401 }),
    });
    const res = await DELETE(req(), params());
    expect(res.status).toBe(401);
    expect(mockPrisma.progressLogEntry.delete).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/org/members/[creatorId]/progress-log/[entryId] · tenancy", () => {
  it("404s a cross-org entry id (indistinguishable from nonexistent)", async () => {
    stubOrg();
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(null);
    const res = await DELETE(req(), params("e-foreign"));
    expect(res.status).toBe(404);
    expect(mockPrisma.progressLogEntry.delete).not.toHaveBeenCalled();

    const lookup = mockPrisma.progressLogEntry.findFirst.mock.calls[0][0];
    expect(lookup.where).toEqual({ id: "e-foreign", brandId: "org-A" });
  });

  it("plain 404 on a double-delete (no idempotent-200 special case)", async () => {
    stubOrg();
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue(null);
    const res = await DELETE(req(), params());
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/org/members/[creatorId]/progress-log/[entryId] · moderation delete", () => {
  it("200s deleting an own-org, MEMBER-authored entry (moderation path)", async () => {
    stubOrg();
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue({
      id: "e1",
      authorRole: "MEMBER",
    });
    const res = await DELETE(req(), params());
    expect(res.status).toBe(200);
    expect(mockPrisma.progressLogEntry.delete).toHaveBeenCalledWith({
      where: { id: "e1" },
    });
  });

  it("200s deleting an own-org, LEADER-authored entry (another manager's note)", async () => {
    stubOrg();
    mockPrisma.progressLogEntry.findFirst.mockResolvedValue({
      id: "e1",
      authorRole: "LEADER",
    });
    const res = await DELETE(req(), params());
    expect(res.status).toBe(200);
  });
});
