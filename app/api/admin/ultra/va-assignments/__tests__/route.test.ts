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
const vaProfileFindManyMock = vi.hoisted(() => vi.fn());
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
    vaProfile: { findMany: (...a: unknown[]) => vaProfileFindManyMock(...a) },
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
  vaProfileFindManyMock.mockResolvedValue([]);
});

describe("GET /api/admin/ultra/va-assignments", () => {
  it("returns vas, creators, and maxPerVa", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.maxPerVa).toBe(3);
  });

  it("surfaces each VA's OWN maxCreators in the read model (per-VA cap, default 3)", async () => {
    brandTeamFindManyMock.mockResolvedValue([
      { userId: "va-1", user: { name: "A", email: "a@x.com" }, brand: { brandName: "Org1" } },
      { userId: "va-2", user: { name: "B", email: "b@x.com" }, brand: { brandName: "Org2" } },
    ]);
    // va-1 has a raised cap of 5; va-2 has no profile row → default 3.
    vaProfileFindManyMock.mockResolvedValue([{ vaUserId: "va-1", maxCreators: 5 }]);
    const res = await GET();
    const body = await res.json();
    const byId = Object.fromEntries(
      body.vas.map((v: { userId: string; maxCreators: number }) => [v.userId, v.maxCreators]),
    );
    expect(byId["va-1"]).toBe(5);
    expect(byId["va-2"]).toBe(3);
    // The read model queries profiles for exactly the listed VAs.
    expect(vaProfileFindManyMock).toHaveBeenCalledWith({
      where: { vaUserId: { in: ["va-1", "va-2"] } },
      select: { vaUserId: true, maxCreators: true },
    });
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

  it("rejects (409) at the DEFAULT cap of 3 (profile without an explicit maxCreators)", async () => {
    const tx = makeTx({ vaCount: 3 }); // default profile → resolveVaMaxCreators → 3
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("A VA can manage at most 3 creators");
    expect(vaCreateMock).not.toHaveBeenCalled();
  });

  it("honors a RAISED cap: maxCreators=5 lets a 4th (and 5th) assignment succeed", async () => {
    const tx = makeTx({
      vaCount: 4,
      profile: {
        id: "prof-1",
        timezone: "America/Los_Angeles",
        workingHours: { start: "09:00", end: "17:00" },
        maxCreators: 5,
      },
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(200);
    expect(vaCreateMock).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
    // The cap load reads the VA's OWN profile (incl. maxCreators) inside the tx.
    expect(tx.vaProfile.findUnique).toHaveBeenCalledWith({
      where: { vaUserId: "va-1" },
      select: { id: true, maxCreators: true },
    });
  });

  it("rejects the 6th assignment (409) when maxCreators=5 and the VA already holds 5", async () => {
    const tx = makeTx({
      vaCount: 5,
      profile: {
        id: "prof-1",
        timezone: "America/Los_Angeles",
        workingHours: { start: "09:00", end: "17:00" },
        maxCreators: 5,
      },
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("A VA can manage at most 5 creators");
    expect(vaCreateMock).not.toHaveBeenCalled();
  });

  it("CONCURRENCY: cap + count are both read from the TX client, so a VA at cap−1 admits exactly one of two racers", async () => {
    const raisedProfile = {
      id: "prof-1",
      timezone: "America/Los_Angeles",
      workingHours: { start: "09:00", end: "17:00" },
      maxCreators: 5,
    };

    // Racer A commits first: it sees count 4 (cap−1) → assignment created.
    const txA = makeTx({ vaCount: 4, profile: raisedProfile });
    transactionMock.mockImplementationOnce(async (fn: (t: unknown) => Promise<void>) => fn(txA));
    const resA = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-A" }));
    expect(resA.status).toBe(200);
    expect(vaCreateMock).toHaveBeenCalledTimes(1);
    // The gating count was read from the tx client (Serializable), not a stale
    // pre-tx snapshot — this is what closes the over-cap race.
    expect(txA.vaAssignment.count).toHaveBeenCalledWith({ where: { vaUserId: "va-1" } });
    expect(txA.vaProfile.findUnique).toHaveBeenCalled();

    // Racer B serializes AFTER A: it re-reads the now-committed count 5 (== cap)
    // inside its own tx → 409, no second create.
    const txB = makeTx({ vaCount: 5, profile: raisedProfile });
    transactionMock.mockImplementationOnce(async (fn: (t: unknown) => Promise<void>) => fn(txB));
    const resB = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-B" }));
    expect(resB.status).toBe(409);
    expect(txB.vaAssignment.count).toHaveBeenCalledWith({ where: { vaUserId: "va-1" } });
    // Still exactly one create across both racers.
    expect(vaCreateMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST — (J10-3) tx budget + P2028 mapping", () => {
  it("pins the explicit tx budget (Serializable + 60s timeout, 10s maxWait) so the assignment can wait the lifecycle lock out", async () => {
    const tx = makeTx();
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(200);

    const opts = transactionMock.mock.calls[0][1] as {
      isolationLevel?: unknown;
      timeout?: number;
      maxWait?: number;
    };
    // Isolation is preserved AND the budget is added (without a budget the 5s
    // default would 409 spuriously while blocked on the lifecycle advisory lock).
    expect(opts).toMatchObject({ timeout: 60_000, maxWait: 10_000 });
    expect(opts.isolationLevel).toBeDefined();
  });

  // (J11-F2) EXPLICIT-ACCEPT policy test for THIS budget site: waiter budget ==
  // holder budget (both 60s), so a full-budget wait on the advisory lock is
  // INTENTIONALLY returned as a retryable 409 rather than the budget being grown to
  // leave teardown headroom (a 60s request already brushes platform request
  // limits). P2028 is the "waited the full budget" signal.
  it("P2028 (waited the full budget on the lifecycle lock) → 409 retryable, never a 500", async () => {
    const { Prisma } = await import("@prisma/client");
    transactionMock.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError(
        "Transaction API error: Transaction already closed (timeout)",
        { code: "P2028", clientVersion: "6.3.1" },
      );
    });

    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/try again/i);
    expect(vaCreateMock).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST — Ripple PLATFORM-org VA seats auto-attach the creator (isPlatformOrgId is
// REAL; the fake tx's user.findUnique answers BOTH the creator lookup and the
// seat-org flag probe by args). Legacy brand-org seats keep the strict rule.
// ─────────────────────────────────────────────────────────────────────────────
describe("POST platform-org auto-attach", () => {
  function makePlatformVaTx(opts: {
    seatBrandId?: string | null;
    seatOrgIsPlatform?: boolean;
    creator?: { id: string; plan: string; role: string; brandId: string | null } | null;
    existingAssignment?: { id: string; vaUserId: string } | null;
    vaCount?: number;
    profile?: unknown;
    campaigns?: unknown[];
  } = {}) {
    const seatBrandId =
      opts.seatBrandId === undefined ? "platform-1" : opts.seatBrandId;
    const seatOrgIsPlatform = opts.seatOrgIsPlatform ?? true;
    const creator =
      opts.creator === undefined
        ? { id: "creator-1", plan: "ULTRA", role: "CREATOR", brandId: null }
        : opts.creator;

    const membershipUpsert = vi.fn().mockResolvedValue({ id: "mem-1" });
    const userUpdate = vi.fn().mockResolvedValue({ id: "creator-1" });
    const vaCreate = vi.fn().mockResolvedValue({ id: "assign-1" });
    const vaUpdate = vi.fn().mockResolvedValue({ id: "assign-1" });
    const vaWarmupUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
    const vaWarmupDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const warmupDeleteMany = vi.fn().mockResolvedValue({ count: 0 });

    const userFindUnique = vi.fn(
      async (args: { where: { id: string }; select?: { isPlatformOrg?: boolean } }) => {
        // isPlatformOrgId probes the seat org's flag.
        if (args.where.id === seatBrandId && args.select?.isPlatformOrg) {
          return { isPlatformOrg: seatOrgIsPlatform };
        }
        if (args.where.id === "creator-1") return creator;
        return null;
      },
    );

    const tx = {
      brandTeamMember: {
        findFirst: vi.fn(async (args: { where: { brandId?: string } }) => {
          // vaSeat probe (no brandId) → returns the seat WITH its brandId.
          if (!args.where.brandId) return { id: "seat-any", brandId: seatBrandId };
          // legacy org-scoped probe.
          return args.where.brandId === seatBrandId ? { id: "seat-org" } : null;
        }),
      },
      user: { findUnique: userFindUnique, update: userUpdate },
      brandMembership: { upsert: membershipUpsert },
      vaAssignment: {
        findUnique: vi.fn().mockResolvedValue(opts.existingAssignment ?? null),
        count: vi.fn().mockResolvedValue(opts.vaCount ?? 1),
        findMany: vi.fn().mockResolvedValue([{ creatorUserId: "creator-1" }]),
        create: vaCreate,
        update: vaUpdate,
      },
      vaProfile: {
        findUnique: vi.fn().mockResolvedValue(
          opts.profile === undefined
            ? { id: "prof-1", timezone: "America/Los_Angeles", workingHours: { start: "09:00", end: "17:00" } }
            : opts.profile,
        ),
      },
      campaign: {
        findMany: vi.fn().mockResolvedValue(
          opts.campaigns ?? [
            { id: "camp-1", userId: "creator-1", dailyVideos: 2, postIntervalMin: 120 },
          ],
        ),
      },
      vaWarmupTask: { updateMany: vaWarmupUpdateMany, deleteMany: vaWarmupDeleteMany },
      warmupTask: { deleteMany: warmupDeleteMany },
      _spies: { membershipUpsert, userUpdate, vaCreate, vaUpdate },
    };
    return tx;
  }

  it("(10) platform VA seat + ULTRA creator with NO org → assignment + membership upsert + brandId stamped (all three)", async () => {
    const tx = makePlatformVaTx({ vaCount: 0 });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));
    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(200);
    expect(tx._spies.membershipUpsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "platform-1", creatorId: "creator-1" } },
      create: { brandId: "platform-1", creatorId: "creator-1" },
      update: {},
    });
    expect(tx._spies.userUpdate).toHaveBeenCalledWith({
      where: { id: "creator-1" },
      data: { brandId: "platform-1" },
    });
    expect(tx._spies.vaCreate).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
  });

  it("(11) platform VA seat + creator ALREADY on platform (membership drift) → membership HEALED, assignment created, brandId UNTOUCHED", async () => {
    const tx = makePlatformVaTx({
      creator: { id: "creator-1", plan: "ULTRA", role: "CREATOR", brandId: "platform-1" },
      vaCount: 0,
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));
    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(200);
    expect(tx._spies.membershipUpsert).toHaveBeenCalledTimes(1);
    // brandId already the platform org → never overwritten.
    expect(tx._spies.userUpdate).not.toHaveBeenCalled();
    expect(tx._spies.vaCreate).toHaveBeenCalledTimes(1);
  });

  it("(12) platform VA seat + creator committed to a DIFFERENT org → 409 and NO membership/brandId writes", async () => {
    const tx = makePlatformVaTx({
      creator: { id: "creator-1", plan: "ULTRA", role: "CREATOR", brandId: "other-org" },
      vaCount: 0,
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));
    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/different organization/i);
    expect(tx._spies.membershipUpsert).not.toHaveBeenCalled();
    expect(tx._spies.userUpdate).not.toHaveBeenCalled();
    expect(tx._spies.vaCreate).not.toHaveBeenCalled();
  });

  it("(13) LEGACY (non-platform) VA seat + creator with NO org → 409 unchanged, NO auto-attach writes", async () => {
    const tx = makePlatformVaTx({
      seatBrandId: "brand-legacy",
      seatOrgIsPlatform: false,
      creator: { id: "creator-1", plan: "ULTRA", role: "CREATOR", brandId: null },
      vaCount: 0,
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));
    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/no organization/i);
    expect(tx._spies.membershipUpsert).not.toHaveBeenCalled();
    expect(tx._spies.userUpdate).not.toHaveBeenCalled();
  });

  it("(14) platform VA seat at CAPACITY → 409 AND no membership/brandId side effects (checks fire BEFORE auto-attach — #753)", async () => {
    const tx = makePlatformVaTx({
      creator: { id: "creator-1", plan: "ULTRA", role: "CREATOR", brandId: null },
      vaCount: 3, // default cap 3 → 3 >= 3 rejects
      profile: { id: "prof-1", timezone: "America/Los_Angeles", workingHours: { start: "09:00", end: "17:00" } },
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));
    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/at most 3 creators/i);
    expect(tx._spies.membershipUpsert).not.toHaveBeenCalled();
    expect(tx._spies.userUpdate).not.toHaveBeenCalled();
    expect(tx._spies.vaCreate).not.toHaveBeenCalled();
  });

  it("(15) non-ULTRA creator → 404 unchanged, NO writes", async () => {
    const tx = makePlatformVaTx({
      creator: { id: "creator-1", plan: "PRO", role: "CREATOR", brandId: null },
    });
    transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<void>) => fn(tx));
    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "creator-1" }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/Ultra creator not found/i);
    expect(tx._spies.membershipUpsert).not.toHaveBeenCalled();
    expect(tx._spies.vaCreate).not.toHaveBeenCalled();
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
