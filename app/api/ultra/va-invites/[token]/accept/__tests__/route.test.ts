import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "crypto";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockTx = vi.hoisted(() => ({
  vaInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
  vaAssignment: { findUnique: vi.fn(), count: vi.fn(), create: vi.fn() },
}));
const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<void>) => fn(mockTx)),
  user: { findUnique: vi.fn() },
}));
const mockInviteTeamMember = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => ({ status: "added" })),
);

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/team/provision", () => ({ inviteTeamMember: mockInviteTeamMember }));
vi.mock("@prisma/client", () => ({ Prisma: { TransactionIsolationLevel: { Serializable: "Serializable" } } }));

import { POST } from "../route";

const RAW_TOKEN = "rawEmailedToken_abc123";
const RAW_TOKEN_HASH = createHash("sha256")
  .update(RAW_TOKEN, "utf8")
  .digest("hex");

const invite = {
  id: "inv1",
  token: RAW_TOKEN_HASH,
  tokenHash: RAW_TOKEN_HASH,
  vaEmail: "va@test.com",
  creatorUserId: "creator-1",
  expiresAt: new Date(Date.now() + 86400000),
  acceptedAt: null,
  creator: { id: "creator-1", plan: "ULTRA", brandId: "brand-1", name: "Creator" },
};

function accept(token = RAW_TOKEN) {
  return POST(new NextRequest("http://localhost", { method: "POST" }), {
    params: Promise.resolve({ token }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "va-1",
    session: { user: { role: "CREATOR", email: "va@test.com" } },
    error: null,
  });
  // The mock DB resolves ONLY the stored hash — mirrors the unique tokenHash
  // index. A route querying with the raw token would find nothing.
  mockTx.vaInvite.findUnique.mockImplementation(
    async (args: { where: { tokenHash?: string; token?: string } }) =>
      args.where.tokenHash === RAW_TOKEN_HASH ? invite : null,
  );
  mockTx.vaAssignment.findUnique.mockResolvedValue(null);
  mockTx.vaAssignment.count.mockResolvedValue(0);
  mockTx.vaInvite.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.user.findUnique.mockResolvedValue({ brandName: "Acme", name: "Acme", orgType: "BRAND" });
});

describe("POST /api/ultra/va-invites/[token]/accept", () => {
  it("looks up by SHA-256 of the URL token, never by the raw value", async () => {
    const res = await accept();
    expect(res.status).toBe(200);
    const where = mockTx.vaInvite.findUnique.mock.calls[0][0].where;
    expect(where).toEqual({ tokenHash: RAW_TOKEN_HASH });
    expect(where.token).toBeUndefined();
  });

  it("accepts an OUTSTANDING pre-migration emailed link (backfilled hash)", async () => {
    // Row simulates the migration backfill of a legacy raw-token invite; the
    // raw token from the old email must still resolve and complete.
    const res = await accept(RAW_TOKEN);
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
  });

  it("404s the STORED hash itself (a DB leak is not replayable)", async () => {
    const res = await accept(RAW_TOKEN_HASH);
    expect(res.status).toBe(404);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
  });

  it("rejects wrong email with 403 and consumes nothing", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "va-1",
      session: { user: { role: "CREATOR", email: "other@test.com" } },
      error: null,
    });
    const res = await accept();
    expect(res.status).toBe(403);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
  });

  it("creates assignment and provisions brand VA seat", async () => {
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
    expect(mockInviteTeamMember).toHaveBeenCalledTimes(1);
  });

  it("409s BEFORE consuming when the creator has no brand org (invite stays retryable)", async () => {
    mockTx.vaInvite.findUnique.mockResolvedValue({
      ...invite,
      creator: { ...invite.creator, brandId: null },
    });
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("no brand organization");
    // NOTHING was consumed or created — the same link works after an admin
    // assigns the org (this is the permanent-lockout fix).
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockInviteTeamMember).not.toHaveBeenCalled();
  });

  it("410s an expired invite without consuming it", async () => {
    mockTx.vaInvite.findUnique.mockResolvedValue({
      ...invite,
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await accept();
    expect(res.status).toBe(410);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
  });

  it("410s an already-accepted invite", async () => {
    mockTx.vaInvite.findUnique.mockResolvedValue({
      ...invite,
      acceptedAt: new Date(),
    });
    const res = await accept();
    expect(res.status).toBe(410);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
  });

  it("410s when the creator dropped off Ultra", async () => {
    mockTx.vaInvite.findUnique.mockResolvedValue({
      ...invite,
      creator: { ...invite.creator, plan: "MAX" },
    });
    const res = await accept();
    expect(res.status).toBe(410);
  });

  it("403s BRAND sessions", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "brand-1",
      session: { user: { role: "BRAND", email: "va@test.com" } },
      error: null,
    });
    const res = await accept();
    expect(res.status).toBe(403);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("409s at the VA creator cap without creating an assignment", async () => {
    mockTx.vaAssignment.count.mockResolvedValue(3);
    const res = await accept();
    expect(res.status).toBe(409);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
  });
});
