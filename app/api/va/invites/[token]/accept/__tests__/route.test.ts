import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockTx = vi.hoisted(() => ({
  vaInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
  vaAssignment: { findUnique: vi.fn(), count: vi.fn(), create: vi.fn() },
}));
const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<void>) => fn(mockTx)),
  user: { findUnique: vi.fn() },
}));
const mockInviteTeamMember = vi.hoisted(() => vi.fn(async () => ({ status: "added" })));

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/team/provision", () => ({ inviteTeamMember: (...a: unknown[]) => mockInviteTeamMember(...a) }));
vi.mock("@prisma/client", () => ({ Prisma: { TransactionIsolationLevel: { Serializable: "Serializable" } } }));

import { POST } from "../route";

const invite = {
  id: "inv1",
  token: "tok",
  vaEmail: "va@test.com",
  creatorUserId: "creator-1",
  expiresAt: new Date(Date.now() + 86400000),
  acceptedAt: null,
  creator: { id: "creator-1", plan: "ULTRA", brandId: "brand-1", name: "Creator" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "va-1",
    session: { user: { role: "CREATOR", email: "va@test.com" } },
    error: null,
  });
  mockTx.vaInvite.findUnique.mockResolvedValue(invite);
  mockTx.vaAssignment.findUnique.mockResolvedValue(null);
  mockTx.vaAssignment.count.mockResolvedValue(0);
  mockTx.vaInvite.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.user.findUnique.mockResolvedValue({ brandName: "Acme", name: "Acme", orgType: "BRAND" });
});

describe("POST /api/va/invites/[token]/accept", () => {
  it("rejects wrong email", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "va-1",
      session: { user: { role: "CREATOR", email: "other@test.com" } },
      error: null,
    });
    const res = await POST(new NextRequest("http://localhost", { method: "POST" }), { params: Promise.resolve({ token: "tok" }) });
    expect(res.status).toBe(403);
  });

  it("creates assignment and provisions brand VA seat", async () => {
    const res = await POST(new NextRequest("http://localhost", { method: "POST" }), { params: Promise.resolve({ token: "tok" }) });
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
    expect(mockInviteTeamMember).toHaveBeenCalled();
  });
});
