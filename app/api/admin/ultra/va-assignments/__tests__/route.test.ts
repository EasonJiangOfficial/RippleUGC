import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const brandTeamFindManyMock = vi.hoisted(() => vi.fn());
const userFindManyMock = vi.hoisted(() => vi.fn());
const vaFindManyMock = vi.hoisted(() => vi.fn());
const vaFindUniqueMock = vi.hoisted(() => vi.fn());
const vaCountMock = vi.hoisted(() => vi.fn());
const vaCreateMock = vi.hoisted(() => vi.fn());
const vaDeleteMock = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: { findMany: (...a: unknown[]) => brandTeamFindManyMock(...a) },
    user: { findMany: (...a: unknown[]) => userFindManyMock(...a) },
    vaAssignment: {
      findMany: (...a: unknown[]) => vaFindManyMock(...a),
      findUnique: (...a: unknown[]) => vaFindUniqueMock(...a),
      count: (...a: unknown[]) => vaCountMock(...a),
      create: (...a: unknown[]) => vaCreateMock(...a),
      delete: (...a: unknown[]) => vaDeleteMock(...a),
    },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

import { GET, POST, DELETE } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  brandTeamFindManyMock.mockResolvedValue([]);
  userFindManyMock.mockResolvedValue([]);
  vaFindManyMock.mockResolvedValue([]);
});

describe("GET /api/admin/ultra/va-assignments", () => {
  it("returns vas, creators, and maxPerVa", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.maxPerVa).toBe(3);
  });
});

/**
 * Build a fake serializable tx client. `overrides` tune the individual mocks so
 * each test can drive a distinct branch. The VA seat lookup is org-aware: it
 * returns a seat only when the query's brandId matches (or is absent, for the
 * "any VA seat" probe) so the S6 org-match is exercised faithfully.
 */
function makeTx(overrides: {
  creator?: { id: string; plan: string; role: string; brandId: string | null } | null;
  vaOrgId?: string; // the org the VA holds a seat in
  existingAssignment?: { id: string; vaUserId: string } | null;
  vaCount?: number;
  profile?: unknown;
  campaigns?: unknown[];
} = {}) {
  const creator =
    overrides.creator === undefined
      ? { id: "creator-1", plan: "ULTRA", role: "CREATOR", brandId: "brand-1" }
      : overrides.creator;
  const vaOrgId = overrides.vaOrgId ?? "brand-1";
  const vaWarmupUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
  const vaWarmupDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
  const warmupDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
  const vaUpdate = vi.fn().mockResolvedValue({ id: "assign-1" });

  const tx = {
    brandTeamMember: {
      findFirst: vi.fn(async (args: { where: { brandId?: string } }) => {
        // "any VA seat" probe (no brandId) → present when the VA exists at all.
        if (!args.where.brandId) return { id: "seat-any" };
        // org-scoped probe → present only when it matches the VA's org.
        return args.where.brandId === vaOrgId ? { id: "seat-org" } : null;
      }),
    },
    user: { findUnique: vi.fn().mockResolvedValue(creator) },
    vaAssignment: {
      findUnique: vi.fn().mockResolvedValue(overrides.existingAssignment ?? null),
      count: vi.fn().mockResolvedValue(overrides.vaCount ?? 1),
      findMany: vi.fn().mockResolvedValue([{ creatorUserId: "creator-1" }]),
      create: vaCreateMock,
      update: vaUpdate,
    },
    vaProfile: {
      findUnique: vi.fn().mockResolvedValue(
        overrides.profile === undefined
          ? { id: "prof-1", timezone: "America/Los_Angeles", workingHours: { start: "09:00", end: "17:00" } }
          : overrides.profile,
      ),
    },
    campaign: {
      findMany: vi.fn().mockResolvedValue(
        overrides.campaigns ?? [
          { id: "camp-1", userId: "creator-1", dailyVideos: 2, postIntervalMin: 120 },
        ],
      ),
    },
    vaWarmupTask: { updateMany: vaWarmupUpdateMany, deleteMany: vaWarmupDeleteMany },
    warmupTask: { deleteMany: warmupDeleteMany },
    _spies: { vaUpdate, vaWarmupUpdateMany, vaWarmupDeleteMany, warmupDeleteMany },
  };
  return tx;
}

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/admin/ultra/va-assignments", () => {
  it("creates assignment in serializable tx when under cap AND the VA seat org-matches the creator", async () => {
    const tx = makeTx();
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(200);
    expect(vaCreateMock).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
    // (S6) an org-scoped VA-seat lookup ran against the creator's brand.
    expect(tx.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: { userId: "va-1", role: "VA", brandId: "brand-1" },
      select: { id: true },
    });
  });

  it("(S6) rejects 409 and writes NOTHING when the VA seat is in a DIFFERENT org than the creator", async () => {
    // VA holds a seat only in brand-2; the creator is in brand-1.
    const tx = makeTx({ vaOrgId: "brand-2" });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/different organization/i);
    expect(vaCreateMock).not.toHaveBeenCalled();
    expect(tx._spies.vaUpdate).not.toHaveBeenCalled();
  });

  it("(S6) rejects 409 when the creator has NO org assigned", async () => {
    const tx = makeTx({ creator: { id: "creator-1", plan: "ULTRA", role: "CREATOR", brandId: null } });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/no organization/i);
    expect(vaCreateMock).not.toHaveBeenCalled();
  });

  it("404s when the VA has no VA seat at all", async () => {
    const tx = makeTx();
    // Both probes return null → not a VA.
    tx.brandTeamMember.findFirst = vi.fn(async () => null);
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "ghost", creatorUserId: "creator-1" }));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("VA not found");
  });

  it("(S7) REASSIGNS a creator from VA A to VA B — updates the assignment AND transfers warmup, never a second row", async () => {
    const tx = makeTx({
      existingAssignment: { id: "assign-1", vaUserId: "va-A" },
      vaCount: 0, // target VA B is empty
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-B", creatorUserId: "creator-1" }));
    expect(res.status).toBe(200);
    // The unique assignment is MOVED (update), never a duplicate create.
    expect(tx._spies.vaUpdate).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
      data: { vaUserId: "va-B" },
    });
    expect(vaCreateMock).not.toHaveBeenCalled();
    // Per-post warmup TRANSFERS to B (updateMany → vaUserId B), not deleted.
    expect(tx._spies.vaWarmupUpdateMany).toHaveBeenCalledTimes(1);
    const transfer = tx._spies.vaWarmupUpdateMany.mock.calls[0][0];
    expect(transfer.data.vaUserId).toBe("va-B");
    expect(transfer.data.claimedAt).toBeNull();
    expect(transfer.where.scheduledPost).toEqual({ userId: "creator-1" });
    expect(tx._spies.vaWarmupDeleteMany).not.toHaveBeenCalled();
    // Daily rows cleared so the [account, day] unique no longer blocks B's mint.
    expect(tx._spies.warmupDeleteMany).toHaveBeenCalledTimes(1);
  });

  it("(S7) reassign is idempotent (same VA) — returns 200 with no writes", async () => {
    const tx = makeTx({ existingAssignment: { id: "assign-1", vaUserId: "va-1" } });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(200);
    expect(vaCreateMock).not.toHaveBeenCalled();
    expect(tx._spies.vaUpdate).not.toHaveBeenCalled();
    expect(tx._spies.vaWarmupUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects (409) and does NOT create when the VA has no VaProfile", async () => {
    const tx = makeTx({ profile: null });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    expect(vaCreateMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toContain("Set this VA's shift");
  });

  it("rejects (409) and does NOT create when the roster over-fills the shift", async () => {
    const tx = makeTx({
      profile: { timezone: "America/Los_Angeles", workingHours: { start: "09:00", end: "10:00" } },
      campaigns: [{ id: "camp-1", userId: "creator-1", dailyVideos: 40, postIntervalMin: 120 }],
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    expect(vaCreateMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toContain("over shift capacity");
  });
});

describe("DELETE /api/admin/ultra/va-assignments", () => {
  it("deletes assignment by creatorUserId AND cancels the creator's stranded warmup in one tx", async () => {
    vaFindUniqueMock.mockResolvedValue({ id: "assign-1" });
    const vaWarmupDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const warmupDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const vaWarmupUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
    const tx = {
      vaAssignment: { delete: vaDeleteMock },
      vaWarmupTask: { updateMany: vaWarmupUpdateMany, deleteMany: vaWarmupDeleteMany },
      warmupTask: { deleteMany: warmupDeleteMany },
    };
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const req = new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ creatorUserId: "creator-1" }),
    });
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    expect(vaDeleteMock).toHaveBeenCalledWith({ where: { id: "assign-1" } });
    // Pure UNASSIGN → per-post PENDING warmup DELETED (never transferred).
    expect(vaWarmupDeleteMany).toHaveBeenCalledTimes(1);
    expect(vaWarmupUpdateMany).not.toHaveBeenCalled();
    expect(warmupDeleteMany).toHaveBeenCalledTimes(1);
  });

  it("404s (no tx) when the creator has no assignment", async () => {
    vaFindUniqueMock.mockResolvedValue(null);
    const req = new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ creatorUserId: "nobody" }),
    });
    const res = await DELETE(req);
    expect(res.status).toBe(404);
    expect(transactionMock).not.toHaveBeenCalled();
  });
});
