/**
 * Tests for GET /api/va/creators/[id]/stats — per-creator VA stats.
 *
 * The route absorbed the `creator` head that used to come from the deleted
 * sibling `GET /api/va/creators/[id]/warmup`, so prisma is mocked here now.
 *
 * `getVaCreatorStats` is (vaUserId, creatorUserId): the warmup counts it reads
 * are per (VA, creator), not global — `WarmupTask` is still a live model. A
 * V2-branch iteration briefly dropped the warmup product and made the helper
 * creator-scoped; that deletion did not ship, so BOTH ids are asserted here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockGetVaCreatorStats = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/creator-stats", () => ({
  getVaCreatorStats: (...args: unknown[]) => mockGetVaCreatorStats(...args),
}));

const mockUserFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) } },
}));

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

import { GET } from "../[id]/stats/route";

function call(id: string) {
  return GET(new Request(`http://localhost/api/va/creators/${id}/stats`), {
    params: Promise.resolve({ id }),
  });
}

function vaOk(creatorIds: string[]) {
  return { vaUserId: "va1", brandId: "org1", creatorIds, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetVaCreatorStats.mockResolvedValue({
    connectedAccounts: 3,
    upcomingPosts: 1,
  });
  mockUserFindUnique.mockResolvedValue({
    id: "cA",
    name: "Cara",
    email: "cara@x.com",
  });
});

describe("GET /api/va/creators/[id]/stats — auth + IDOR", () => {
  it("non-VA session → requireVa error, no data read", async () => {
    mockRequireVa.mockResolvedValue({
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await call("cA");
    expect(res.status).toBe(403);
    expect(mockGetVaCreatorStats).not.toHaveBeenCalled();
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });

  it("id NOT in assignment scope → 404, no data read", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cB"]));

    const res = await call("cA");
    expect(res.status).toBe(404);
    expect(mockGetVaCreatorStats).not.toHaveBeenCalled();
    // The creator head is gated by the SAME scope check — a foreign id must not
    // even confirm the user exists.
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });
});

describe("GET /api/va/creators/[id]/stats — scoped read", () => {
  it("scopes to the in-scope creator id", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA"]));

    await call("cA");

    // Scoped to the acting VA AND the requested creator — dropping the VA id
    // would make the warmup counts global across every VA.
    expect(mockGetVaCreatorStats).toHaveBeenCalledWith("va1", "cA");
  });

  it("returns the creator head + stats, without money fields", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA"]));

    const res = await call("cA");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator).toEqual({ id: "cA", name: "Cara", email: "cara@x.com" });
    expect(body.stats.connectedAccounts).toBe(3);
    expect(body.stats.upcomingPosts).toBe(1);
    expect(JSON.stringify(body)).not.toMatch(/pay|earn|payout/i);
  });

  it("a vanished creator row 404s rather than returning a headless payload", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA"]));
    mockUserFindUnique.mockResolvedValue(null);

    const res = await call("cA");
    expect(res.status).toBe(404);
  });
});
