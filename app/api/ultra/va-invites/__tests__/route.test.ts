import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { hashInviteToken } from "@/lib/va/invite-token";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockEnqueue = vi.hoisted(() =>
  vi.fn(async (_input: { messageKey: string; to: string; subject: string; html: string }) => ({
    outboxId: "o1",
    deduped: false,
  })),
);
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  vaInvite: { create: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  vaAssignment: { findUnique: vi.fn() },
}));
const mockAcceptUrl = vi.hoisted(() => vi.fn((t: string) => `https://app.test/va-invite/${t}`));

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mockEnqueue }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/email/va-invite", () => ({
  // html carries the acceptUrl verbatim so tests can recover the raw token.
  buildVaInviteEmail: (i: { acceptUrl: string }) => ({ subject: "s", html: i.acceptUrl }),
  vaInviteMessageKey: (id: string) => `va-invite:${id}`,
  vaInviteAcceptUrl: (t: string) => mockAcceptUrl(t),
}));

import { POST, GET, DELETE } from "../route";

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/ultra/va-invites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function deleteReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/ultra/va-invites", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "creator-1",
    session: { user: { role: "CREATOR" } },
    error: null,
  });
  mockPrisma.user.findUnique.mockResolvedValue({ plan: "ULTRA", name: "Creator", email: "c@test.com" });
});

describe("POST /api/ultra/va-invites", () => {
  it("rejects non-ULTRA creators", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "MAX", name: "Creator", email: "c@test.com" });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
  });

  it("rejects BRAND sessions", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "brand-1",
      session: { user: { role: "BRAND" } },
      error: null,
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(403);
  });

  it("rejects self-invite", async () => {
    const res = await POST(postReq({ email: "c@test.com" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
  });

  it("409s when a VA is already assigned", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue({ id: "assign-1" });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(409);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
  });

  it("creates invite and enqueues email", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);
    expect(mockEnqueue.mock.calls[0]?.[0]?.messageKey).toBe("va-invite:inv1");
    const body = await res.json();
    // The response never leaks the token in ANY form.
    expect(JSON.stringify(body)).not.toContain("token");
  });

  it("stores ONLY the SHA-256 digest — never the raw emailed token", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);

    const createData = mockPrisma.vaInvite.create.mock.calls[0][0].data;
    // Both columns carry the same 64-hex digest.
    expect(createData.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(createData.token).toBe(createData.tokenHash);

    // The EMAIL got the raw preimage of exactly that digest.
    const rawToken = mockAcceptUrl.mock.calls[0][0];
    expect(rawToken).toMatch(/^[A-Za-z0-9_-]{32}$/); // base64url, not hex
    expect(rawToken).not.toBe(createData.token);
    expect(hashInviteToken(rawToken)).toBe(createData.tokenHash);
    expect(mockEnqueue.mock.calls[0]?.[0]?.html).toContain(rawToken);
  });
});

describe("GET /api/ultra/va-invites", () => {
  it("lists pending invites without token fields", async () => {
    mockPrisma.vaInvite.findMany.mockResolvedValue([
      { id: "inv1", vaEmail: "va@test.com", expiresAt: new Date("2026-07-15"), createdAt: new Date("2026-07-08") },
    ]);
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invites).toHaveLength(1);
    expect(body.assignedVa).toBeNull();
    expect(JSON.stringify(body)).not.toContain("token");
    // Select never asks the DB for token columns.
    const select = mockPrisma.vaInvite.findMany.mock.calls[0][0].select;
    expect(select.token).toBeUndefined();
    expect(select.tokenHash).toBeUndefined();
  });

  it("rejects non-ULTRA creators", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "PRO", name: "Creator", email: "c@test.com" });
    const res = await GET();
    expect(res.status).toBe(403);
  });
});

describe("DELETE /api/ultra/va-invites (revoke)", () => {
  it("revokes a pending invite scoped to the caller", async () => {
    mockPrisma.vaInvite.deleteMany.mockResolvedValue({ count: 1 });
    const res = await DELETE(deleteReq({ inviteId: "inv1" }));
    expect(res.status).toBe(200);
    expect(mockPrisma.vaInvite.deleteMany).toHaveBeenCalledWith({
      where: { id: "inv1", creatorUserId: "creator-1", acceptedAt: null },
    });
  });

  it("404s when the invite belongs to someone else or is already accepted", async () => {
    mockPrisma.vaInvite.deleteMany.mockResolvedValue({ count: 0 });
    const res = await DELETE(deleteReq({ inviteId: "someone-elses" }));
    expect(res.status).toBe(404);
  });

  it("400s on a missing inviteId", async () => {
    const res = await DELETE(deleteReq({}));
    expect(res.status).toBe(400);
    expect(mockPrisma.vaInvite.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects non-ULTRA creators", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "MAX", name: "Creator", email: "c@test.com" });
    const res = await DELETE(deleteReq({ inviteId: "inv1" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.vaInvite.deleteMany).not.toHaveBeenCalled();
  });
});
