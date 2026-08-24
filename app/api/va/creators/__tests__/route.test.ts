/**
 * GET /api/va/creators — two live ConnectedAccount rows for the same
 * platform + handle (Outstand + Post for Me) must paint as ONE chip, and
 * that chip must be the usable credential.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: async (v: string | null) => v ?? null,
}));

import { GET } from "../route";

function vaOk(creatorIds: string[]) {
  return { vaUserId: "va1", brandId: "org1", creatorIds, error: null };
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    userId: "cA",
    platform: "INSTAGRAM",
    username: "quadtradewayz",
    followersCount: 100,
    autoWarmup: false,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    needsReauthAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireVa.mockResolvedValue(vaOk(["cA"]));
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "cA", name: "Alice", email: "a@example.com", image: null },
  ]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
});

describe("GET /api/va/creators — duplicate live rows collapse to one chip", () => {
  it("selects credential fields so collapse can keep the usable row", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
    await GET();
    expect(mockPrisma.connectedAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          provider: true,
          tokenExpiresAt: true,
          needsReauthAt: true,
        }),
      }),
    );
  });

  it("does not return two chips for the same platform + handle", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      account({ id: "outstand", provider: "OUTSTAND" }),
      account({ id: "pfm", provider: "POST_FOR_ME" }),
    ]);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creators[0].accounts).toHaveLength(1);
  });

  it("keeps the usable Post for Me credential, not the retired Outstand row", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      account({ id: "outstand", provider: "OUTSTAND" }),
      account({ id: "pfm", provider: "POST_FOR_ME" }),
    ]);

    const res = await GET();
    const body = await res.json();
    expect(body.creators[0].accounts[0].id).toBe("pfm");
    expect(body.creators[0].accounts[0]).not.toHaveProperty("provider");
  });

  it("still keeps the usable credential when the retired row is listed second", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      account({ id: "pfm", provider: "POST_FOR_ME" }),
      account({ id: "outstand", provider: "OUTSTAND" }),
    ]);

    const res = await GET();
    const body = await res.json();
    expect(body.creators[0].accounts).toHaveLength(1);
    expect(body.creators[0].accounts[0].id).toBe("pfm");
  });

  it("between two live aggregator rows, keeps the one that is not expired", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      account({
        id: "dead",
        provider: "POST_FOR_ME",
        needsReauthAt: new Date("2026-08-01T00:00:00Z"),
      }),
      account({ id: "live", provider: "POST_FOR_ME", needsReauthAt: null }),
    ]);

    const res = await GET();
    const body = await res.json();
    expect(body.creators[0].accounts).toHaveLength(1);
    expect(body.creators[0].accounts[0].id).toBe("live");
  });

  it("still keeps distinct handles as separate chips", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      account({ id: "a", username: "alice" }),
      account({ id: "b", username: "bob" }),
    ]);

    const res = await GET();
    const body = await res.json();
    expect(body.creators[0].accounts.map((a: { id: string }) => a.id)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("GET /api/va/creators — auth", () => {
  it("non-VA session → returns requireVa's error verbatim, never hits the DB", async () => {
    mockRequireVa.mockResolvedValue({
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });
});
