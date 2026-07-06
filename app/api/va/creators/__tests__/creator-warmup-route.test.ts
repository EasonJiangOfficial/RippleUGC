/**
 * Tests for GET /api/va/creators/[id]/warmup — the per-creator VA warmup read
 * model behind /va/[creatorId].
 *
 * Security-critical surface. These are NEGATIVE tests: each asserts the exact
 * side effects (status, DB calls made / NOT made, response shape), not just
 * "it didn't throw". The invariants under test:
 *
 *   - IDOR guard: an id NOT in the acting VA's assignment scope is 404 and
 *     touches NO DB (the guard runs before any read) — no existence leak, no
 *     cross-VA / unassigned-creator read.
 *   - Today-scoping: the task query is filtered by acting VA, day, and creator.
 *   - Money-safety: even if the DB row over-fetched, the explicit whitelist
 *     map drops any earnings / token / cookie field before it leaves the server.
 *   - Auth passthrough: a non-VA session returns requireVa's error verbatim.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const FIXED_DAY = 20272;

// ── Mocks ────────────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  warmupTask: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

// Deterministic "today" — also avoids importing the entitlement/prisma chain
// that the real warmup-queue module pulls in.
vi.mock("@/lib/va/warmup-queue", () => ({ warmupDayIndex: () => FIXED_DAY }));

import { GET } from "../[id]/warmup/route";

function call(id: string) {
  return GET(new Request(`http://localhost/api/va/creators/${id}/warmup`), {
    params: Promise.resolve({ id }),
  });
}

/** requireVa success union for a VA assigned to `creatorIds`. */
function vaOk(creatorIds: string[]) {
  return { vaUserId: "va1", brandId: "org1", creatorIds, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findUnique.mockResolvedValue({
    id: "cA",
    name: "Creator A",
    email: "a@example.com",
  });
  mockPrisma.warmupTask.findMany.mockResolvedValue([]);
});

describe("GET /api/va/creators/[id]/warmup — auth + IDOR", () => {
  it("non-VA session → returns requireVa's error verbatim, never hits the DB", async () => {
    mockRequireVa.mockResolvedValue({
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await call("cA");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "VA access required" });
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.warmupTask.findMany).not.toHaveBeenCalled();
  });

  it("id NOT in the VA's assignment scope → 404, and NO DB read (IDOR guard before query)", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cB", "cC"])); // cA not assigned

    const res = await call("cA");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Creator not found" });
    // The guard must run BEFORE any DB access — never query another creator.
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.warmupTask.findMany).not.toHaveBeenCalled();
  });

  it("not-yet-assigned VA (empty creatorIds) → 404, no DB read", async () => {
    mockRequireVa.mockResolvedValue(vaOk([]));

    const res = await call("cA");
    expect(res.status).toBe(404);
    expect(mockPrisma.warmupTask.findMany).not.toHaveBeenCalled();
  });

  it("assigned id whose user row vanished → 404 (defensive)", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA"]));
    mockPrisma.user.findUnique.mockResolvedValue(null);

    const res = await call("cA");
    expect(res.status).toBe(404);
  });
});

describe("GET /api/va/creators/[id]/warmup — scoped read", () => {
  it("queries ONLY this creator's tasks for TODAY", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA", "cB"]));

    await call("cA");

    expect(mockPrisma.warmupTask.findMany).toHaveBeenCalledTimes(1);
    const arg = mockPrisma.warmupTask.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      vaUserId: "va1",
      day: FIXED_DAY,
      creatorUserId: "cA",
    });
    // Never widens to the other assigned creator.
    expect(arg.where.creatorUserId).not.toBe("cB");
  });

  it("returns the creator header + mapped tasks with day = today", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA"]));
    mockPrisma.warmupTask.findMany.mockResolvedValue([
      {
        id: "t1",
        status: "PENDING",
        claimedAt: null,
        completedAt: null,
        notes: null,
        connectedAccount: {
          id: "acc1",
          platform: "INSTAGRAM",
          username: "creator_a",
          followersCount: 4200,
        },
        creator: { id: "cA", name: "Creator A", email: "a@example.com" },
      },
    ]);

    const res = await call("cA");
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.day).toBe(FIXED_DAY);
    expect(body.creator).toEqual({
      id: "cA",
      name: "Creator A",
      email: "a@example.com",
    });
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0]).toMatchObject({
      id: "t1",
      status: "PENDING",
      account: {
        id: "acc1",
        platform: "INSTAGRAM",
        username: "creator_a",
        followersCount: 4200,
      },
    });
  });
});

describe("GET /api/va/creators/[id]/warmup — money-safety", () => {
  it("drops any leaked earnings / token / cookie field from the payload (whitelist map)", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA"]));
    // Simulate an over-fetching DB row: the connected account carries the
    // sensitive warmup-bot secrets + an earnings blob. The route's explicit
    // field map MUST strip all of it — a VA never sees tokens or money.
    mockPrisma.warmupTask.findMany.mockResolvedValue([
      {
        id: "t1",
        status: "CLAIMED",
        claimedAt: "2026-07-03T09:00:00.000Z",
        completedAt: null,
        notes: "warmed 5 min",
        connectedAccount: {
          id: "acc1",
          platform: "TIKTOK",
          username: "creator_a",
          followersCount: 100,
          // Sensitive — must never leave the server:
          browserCookies: "ENCRYPTED_COOKIE_BLOB",
          proxyUrl: "ENCRYPTED_PROXY",
          fingerprintSeed: "seed-xyz",
        },
        creator: { id: "cA", name: "Creator A", email: "a@example.com" },
        // Money — must never leave the server:
        totalEarnings: 999900,
        payoutCents: 12345,
      },
    ]);

    const res = await call("cA");
    const raw = JSON.stringify(await res.json());

    for (const forbidden of [
      "browserCookies",
      "ENCRYPTED_COOKIE_BLOB",
      "proxyUrl",
      "ENCRYPTED_PROXY",
      "fingerprintSeed",
      "totalEarnings",
      "payoutCents",
      "999900",
    ]) {
      expect(raw).not.toContain(forbidden);
    }
    // ...but the legitimate warmup fields DO survive.
    expect(raw).toContain("creator_a");
    expect(raw).toContain("warmed 5 min");
  });
});
