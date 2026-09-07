/**
 * Tests — POST /api/editor/orgs/[orgId]/apply.
 *
 * Guarded by the real requireEditor() chokepoint (only its DB dependency,
 * prisma.brandTeamMember, is mocked) — proves a non-editor session (no
 * EDITOR/HEAD_EDITOR seat) is refused before applyToOrg ever runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  seatFindMany: vi.fn(),
  applyToOrg: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // `requireEditor` resolves EVERY editor seat with ONE `findMany` (multi-seat
    // support) rather than the single `findFirst` this file was written
    // against. `seatFindMany` DERIVES the seat list from the same `findFirst`
    // value each case already sets, so every case still expresses exactly the
    // seat it always did: `null` stays a genuine non-editor, a seat stays a
    // seat. See the beforeEach.
    brandTeamMember: {
      findFirst: mocks.findFirst,
      findMany: mocks.seatFindMany,
    },
    editorAssignment: { findMany: mocks.findMany },
  },
}));
vi.mock("@/lib/editor/org-applications", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, applyToOrg: mocks.applyToOrg };
});

import { POST } from "@/app/api/editor/orgs/[orgId]/apply/route";
import { NextRequest } from "next/server";

const ctx = { params: Promise.resolve({ orgId: "org-1" }) };

function req(body?: unknown) {
  return new NextRequest("http://localhost/api/editor/orgs/org-1/apply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // One seat, shaped as `requireEditor` selects it. `platform-org` is the
  // Ripple pool seat the cases already name; every other id is a real org, and
  // that distinction is what `hasOrgRelationship` reads.
  mocks.seatFindMany.mockImplementation(async () => {
    const seat = (await mocks.findFirst()) as
      | { brandId: string; role: string }
      | null
      | undefined;
    return seat
      ? [
          {
            brandId: seat.brandId,
            role: seat.role,
            brand: { isPlatformOrg: seat.brandId === "platform-org" },
          },
        ]
      : [];
  });
});

describe("POST /api/editor/orgs/[orgId]/apply", () => {
  it("401s an unauthenticated caller", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await POST(req({ message: "hi" }), ctx);
    expect(res.status).toBe(401);
    expect(mocks.applyToOrg).not.toHaveBeenCalled();
  });

  it("403s a session with no EDITOR/HEAD_EDITOR seat at all", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "u-1" } });
    mocks.findFirst.mockResolvedValue(null);
    const res = await POST(req({ message: "hi" }), ctx);
    expect(res.status).toBe(403);
    expect(mocks.applyToOrg).not.toHaveBeenCalled();
  });

  it("an approved editor applies; the org id and their own userId are passed through unchanged", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "editor-1" } });
    mocks.findFirst.mockResolvedValue({ brandId: "platform-org", role: "EDITOR" });
    mocks.findMany.mockResolvedValue([]);
    mocks.applyToOrg.mockResolvedValue({
      id: "app-1",
      orgId: "org-1",
      status: "PENDING",
      message: "hi",
      createdAt: new Date().toISOString(),
    });

    const res = await POST(req({ message: "hi" }), ctx);
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.application.status).toBe("PENDING");
    expect(mocks.applyToOrg).toHaveBeenCalledWith({
      editorUserId: "editor-1",
      brandId: "org-1",
      note: "hi",
    });
  });

  it("treats a missing body as an empty apply (message optional)", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "editor-1" } });
    mocks.findFirst.mockResolvedValue({ brandId: "platform-org", role: "EDITOR" });
    mocks.findMany.mockResolvedValue([]);
    mocks.applyToOrg.mockResolvedValue({
      id: "app-1",
      orgId: "org-1",
      status: "PENDING",
      message: null,
      createdAt: new Date().toISOString(),
    });

    const res = await POST(req(undefined), ctx);
    expect(res.status).toBe(201);
    expect(mocks.applyToOrg).toHaveBeenCalledWith({
      editorUserId: "editor-1",
      brandId: "org-1",
      note: null,
    });
  });

  it("maps already_member from the lib layer to 409", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "editor-1" } });
    mocks.findFirst.mockResolvedValue({ brandId: "platform-org", role: "EDITOR" });
    mocks.findMany.mockResolvedValue([]);
    const { OrgApplicationHttpError } = await import("@/lib/editor/org-applications");
    mocks.applyToOrg.mockRejectedValue(new OrgApplicationHttpError(409, "already_member"));

    const res = await POST(req({}), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body).toEqual({ error: "already_member" });
  });
});
