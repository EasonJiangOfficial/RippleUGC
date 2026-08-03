/**
 * POST /api/brand/pay-cycles — custom start/end dates (CUSTOM frequency).
 *
 * Handler-level tests with session, community gate, Prisma, and the
 * pay-cycle service mocked. Pins:
 *
 *   1. A CUSTOM cycle persists the brand-picked start/end EXACTLY as sent
 *      (the window lives on the row; nothing re-derives it from a cadence).
 *   2. Validation: end before/equal to start is 400; a CUSTOM window past
 *      CUSTOM_CYCLE_MAX_DAYS (92) is 400; exactly 92 days is allowed.
 *   3. The existing overlap invariant (no overlap with an OPEN cycle of the
 *      same campaign) applies to CUSTOM too: 409.
 *   4. Presets are unchanged: a WEEKLY cycle with an arbitrary long window
 *      still creates (the cap is CUSTOM-only), and the preset enum still
 *      round-trips.
 *   5. Garbage date strings and unknown frequency values are clean 400s.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const requireBrandManagerMock = vi.fn();
const blockIfCommunityOrgMock = vi.fn();
const userFindUniqueMock = vi.fn();
const campaignFindUniqueMock = vi.fn();
const payCycleFindFirstMock = vi.fn(); // UNLOCKED fast-path pre-check
const payCycleTxFindFirstMock = vi.fn(); // authoritative in-tx re-check (under the lock)
const executeRawMock = vi.fn(async (_q?: unknown) => 0); // advisory-lock take
const createPayCycleMock = vi.fn();

vi.mock("@/lib/brand-auth", () => ({
  requireBrandManager: () => requireBrandManagerMock(),
}));

vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (uid: string) => blockIfCommunityOrgMock(uid),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (args: unknown) => userFindUniqueMock(args) },
    campaign: { findUnique: (args: unknown) => campaignFindUniqueMock(args) },
    payCycle: { findFirst: (args: unknown) => payCycleFindFirstMock(args) },
    // Authoritative create runs in a boundary-lock transaction. The tx client
    // carries $executeRaw (so the REAL acquirePayCycleBoundaryLock takes the
    // advisory lock against it) and its OWN payCycle.findFirst (the in-tx
    // overlap re-check), kept SEPARATE from the unlocked pre-check so a race
    // between the two can be simulated.
    $transaction: async (fn: (tx: unknown) => unknown) =>
      fn({
        $executeRaw: (q: unknown) => executeRawMock(q),
        payCycle: { findFirst: (args: unknown) => payCycleTxFindFirstMock(args) },
      }),
  },
}));

// createPayCycle is called with the tx client as its 2nd arg on the create
// path — forward it so tests can assert the create ran INSIDE the transaction.
vi.mock("@/lib/pay-cycle-service", () => ({
  createPayCycle: (params: unknown, tx?: unknown) => createPayCycleMock(params, tx),
}));

// Import AFTER mocks are wired so the route picks up the mocked modules. The
// boundary-lock module is intentionally NOT mocked: the REAL lock helper runs
// against the tx client's $executeRaw above.
import { POST } from "@/app/api/brand/pay-cycles/route";
import { payCycleBoundaryLockKey } from "@/lib/pay-cycle-boundary-lock";

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/pay-cycles", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function customBody(overrides: Record<string, unknown> = {}) {
  return {
    campaignId: "camp-1",
    frequency: "CUSTOM",
    periodStart: "2026-07-01T00:00:00.000Z",
    periodEnd: "2026-07-20T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Happy-path defaults; individual tests override as needed.
  requireBrandManagerMock.mockResolvedValue({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER",
    error: null,
  });
  blockIfCommunityOrgMock.mockResolvedValue(null);
  userFindUniqueMock.mockResolvedValue({ role: "BRAND" });
  campaignFindUniqueMock.mockResolvedValue({ brandId: "brand-1" });
  payCycleFindFirstMock.mockResolvedValue(null); // no overlapping OPEN cycle (pre-check)
  payCycleTxFindFirstMock.mockResolvedValue(null); // still none under the lock (in-tx re-check)
  createPayCycleMock.mockImplementation((params: Record<string, unknown>) =>
    Promise.resolve({
      id: "pc-new",
      campaignId: params.campaignId,
      brandId: params.brandId,
      frequency: params.frequency,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      status: "OPEN",
      totalAmount: 0,
      closedAt: null,
      paidAt: null,
      createdAt: new Date("2026-06-10T00:00:00.000Z"),
    }),
  );
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("POST /api/brand/pay-cycles — CUSTOM cycles", () => {
  it("creates a CUSTOM cycle and persists the exact brand-picked window", async () => {
    const res = await POST(makeRequest(customBody()));
    expect(res.status).toBe(201);

    expect(createPayCycleMock).toHaveBeenCalledTimes(1);
    const params = createPayCycleMock.mock.calls[0][0];
    expect(params.frequency).toBe("CUSTOM");
    expect(params.brandId).toBe("brand-1");
    expect(params.campaignId).toBe("camp-1");
    expect(params.periodStart).toEqual(new Date("2026-07-01T00:00:00.000Z"));
    expect(params.periodEnd).toEqual(new Date("2026-07-20T00:00:00.000Z"));

    const body = await res.json();
    expect(body.frequency).toBe("CUSTOM");
    expect(body.totalAmount).toBe(0);
    expect(body.totalOwed).toBe(0);
  });

  it("rejects end before start with 400", async () => {
    const res = await POST(
      makeRequest(
        customBody({
          periodStart: "2026-07-20T00:00:00.000Z",
          periodEnd: "2026-07-01T00:00:00.000Z",
        }),
      ),
    );
    expect(res.status).toBe(400);
    expect(createPayCycleMock).not.toHaveBeenCalled();
  });

  it("rejects end equal to start with 400", async () => {
    const res = await POST(
      makeRequest(
        customBody({
          periodStart: "2026-07-01T00:00:00.000Z",
          periodEnd: "2026-07-01T00:00:00.000Z",
        }),
      ),
    );
    expect(res.status).toBe(400);
    expect(createPayCycleMock).not.toHaveBeenCalled();
  });

  it("rejects a CUSTOM window longer than 92 days with 400", async () => {
    const res = await POST(
      makeRequest(
        customBody({
          periodStart: "2026-01-01T00:00:00.000Z",
          periodEnd: "2026-04-04T00:00:00.000Z", // 93 days
        }),
      ),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/92 days/);
    expect(createPayCycleMock).not.toHaveBeenCalled();
  });

  it("allows a CUSTOM window of exactly 92 days", async () => {
    const res = await POST(
      makeRequest(
        customBody({
          periodStart: "2026-01-01T00:00:00.000Z",
          periodEnd: "2026-04-03T00:00:00.000Z", // exactly 92 days
        }),
      ),
    );
    expect(res.status).toBe(201);
    expect(createPayCycleMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a CUSTOM cycle overlapping an OPEN cycle with 409 (existing invariant)", async () => {
    payCycleFindFirstMock.mockResolvedValue({ id: "pc-open" });

    const res = await POST(makeRequest(customBody()));
    expect(res.status).toBe(409);
    expect(createPayCycleMock).not.toHaveBeenCalled();

    // The overlap check must keep targeting OPEN cycles of the same campaign.
    const where = payCycleFindFirstMock.mock.calls[0][0].where;
    expect(where.campaignId).toBe("camp-1");
    expect(where.status).toBe("OPEN");
  });

  it("takes the campaign boundary lock and re-checks overlap INSIDE the transaction before creating", async () => {
    const res = await POST(makeRequest(customBody()));
    expect(res.status).toBe(201);

    // The advisory boundary lock is taken (the REAL acquirePayCycleBoundaryLock
    // ran against the tx client's $executeRaw), keyed on THIS campaign.
    expect(executeRawMock).toHaveBeenCalledTimes(1);
    const sql = executeRawMock.mock.calls[0]?.[0] as unknown as {
      values: unknown[];
    };
    expect(sql.values).toContain(payCycleBoundaryLockKey("camp-1"));

    // The AUTHORITATIVE overlap check runs INSIDE the tx (its own mock), scoped
    // to OPEN cycles of the same campaign — not just the unlocked pre-check.
    expect(payCycleTxFindFirstMock).toHaveBeenCalledTimes(1);
    const txWhere = payCycleTxFindFirstMock.mock.calls[0][0].where;
    expect(txWhere.campaignId).toBe("camp-1");
    expect(txWhere.status).toBe("OPEN");

    // The lock is taken BEFORE the in-tx re-check reads state (so no peer can
    // mutate a boundary between the read and the create).
    expect(executeRawMock.mock.invocationCallOrder[0]).toBeLessThan(
      payCycleTxFindFirstMock.mock.invocationCallOrder[0],
    );

    // createPayCycle runs in the SAME tx: it receives the tx client as 2nd arg.
    expect(createPayCycleMock).toHaveBeenCalledTimes(1);
    expect(createPayCycleMock.mock.calls[0][1]).toBeDefined();
  });

  it("catches an OPEN cycle that appears AFTER the fast-path pre-check via the in-tx re-check → 409, no create", async () => {
    // Pre-check is clear, but a concurrent writer (a capture-extend or another
    // manual create) minted/moved an overlapping OPEN cycle before we took the
    // lock. The authoritative in-tx re-check sees it and rolls the create back.
    payCycleFindFirstMock.mockResolvedValue(null);
    payCycleTxFindFirstMock.mockResolvedValue({ id: "pc-raced" });

    const res = await POST(makeRequest(customBody()));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/overlapping open pay cycle/i);

    // We DID enter the tx and take the lock, but nothing was created.
    expect(executeRawMock).toHaveBeenCalledTimes(1);
    expect(createPayCycleMock).not.toHaveBeenCalled();
  });

  it("rejects invalid date strings with 400 instead of a Prisma 500", async () => {
    const res = await POST(
      makeRequest(customBody({ periodStart: "not-a-date" })),
    );
    expect(res.status).toBe(400);
    expect(createPayCycleMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown frequency value with 400", async () => {
    const res = await POST(makeRequest(customBody({ frequency: "DAILY" })));
    expect(res.status).toBe(400);
    expect(createPayCycleMock).not.toHaveBeenCalled();
  });

  it("returns 403 for non-brand users (no org membership)", async () => {
    const { NextResponse } = await import("next/server");
    requireBrandManagerMock.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await POST(makeRequest(customBody()));
    expect(res.status).toBe(403);
    expect(createPayCycleMock).not.toHaveBeenCalled();
  });

  it("a team MANAGER creates a cycle scoped to the BRAND's id, not their own userId", async () => {
    requireBrandManagerMock.mockResolvedValue({
      userId: "coach-1",
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });
    const res = await POST(makeRequest(customBody()));
    expect(res.status).toBe(201);
    // The community gate and the create are keyed on the resolved brandId.
    expect(blockIfCommunityOrgMock).toHaveBeenCalledWith("brand-1");
    expect(createPayCycleMock.mock.calls[0][0].brandId).toBe("brand-1");
  });
});

describe("POST /api/brand/pay-cycles — presets unchanged", () => {
  it("still creates a WEEKLY cycle with explicit dates", async () => {
    const res = await POST(
      makeRequest(
        customBody({
          frequency: "WEEKLY",
          periodStart: "2026-07-01T00:00:00.000Z",
          periodEnd: "2026-07-08T00:00:00.000Z",
        }),
      ),
    );
    expect(res.status).toBe(201);
    expect(createPayCycleMock.mock.calls[0][0].frequency).toBe("WEEKLY");
  });

  it("does NOT apply the 92-day cap to presets (long MONTHLY-labelled window still creates)", async () => {
    const res = await POST(
      makeRequest(
        customBody({
          frequency: "MONTHLY",
          periodStart: "2026-01-01T00:00:00.000Z",
          periodEnd: "2026-12-31T00:00:00.000Z", // 364 days, allowed pre-change
        }),
      ),
    );
    expect(res.status).toBe(201);
    expect(createPayCycleMock).toHaveBeenCalledTimes(1);
  });
});
