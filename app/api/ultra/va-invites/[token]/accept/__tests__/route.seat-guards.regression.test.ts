/**
 * REGRESSION — the confined-seat guards must run BEFORE the VA self-heal attach.
 *
 * The self-heal branch (an existing VaAssignment for THIS va while the invite is
 * still pending) recreated a missing /va seat and CONSUMED the invite, then
 * returned — and every acting-user precondition (the editor / cross-org-VA /
 * managed-creator guards) sat BELOW that return. So a VA whose org-A seat was
 * removed while they hold a HEAD_EDITOR seat in org B could open the still-
 * pending invite, remint the org-A VA seat, and burn their single VA slot into a
 * permanent /editor bounce — the exact harm the route's own comment claims to
 * fail-closed against, unreachable on this branch.
 *
 * These tests seed that SECOND-ORG fixture (which the prior accept-route suites
 * never constructed, which is why nobody exercised the bypass) and assert SIDE
 * EFFECTS — no seat attach, no assignment, no invite claim — not just the status
 * code. Prisma is mocked, but findCrossOrgConfinedSeatTx runs FOR REAL against a
 * where-respecting brandTeamMember.findFirst fake, so the load-bearing
 * `brandId: { not: orgId }` cross-org scope is genuinely exercised.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "crypto";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockTx = vi.hoisted(() => ({
  vaInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
  vaAssignment: { findUnique: vi.fn(), count: vi.fn(), create: vi.fn() },
  vaProfile: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  brandTeamMember: { findFirst: vi.fn() },
}));
const mockTransaction = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({ $transaction: mockTransaction }));
type AttachResult =
  | { status: "added" | "already-member"; memberId: string }
  | { status: "role-conflict"; memberId: string; existingRole: string };
const mockAttach = vi.hoisted(() =>
  vi.fn(
    async (_tx: unknown, _params: unknown): Promise<AttachResult> => ({
      status: "added",
      memberId: "m1",
    }),
  ),
);
const mockNotifyAdded = vi.hoisted(() => vi.fn(async (_input: unknown) => true));

// In-memory BrandTeamMember table backing a WHERE-respecting findFirst fake, so
// the real findCrossOrgConfinedSeatTx predicate is exercised — in particular the
// `brandId: { not: orgId }` scope (a SAME-org seat must NOT count) and the role
// `in` filter (MANAGER must NOT count). A resolved-value mock could not tell
// those mutations apart.
interface SeatRow {
  userId: string;
  brandId: string;
  role: string;
}
const seatState = vi.hoisted(() => ({ rows: [] as SeatRow[] }));

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/team/provision", () => ({
  attachTeamMemberTx: (...a: unknown[]) => mockAttach(...(a as [unknown, unknown])),
  notifyTeamMemberAdded: (input: unknown) => mockNotifyAdded(input),
}));
vi.mock("@prisma/client", () => ({
  Prisma: { TransactionIsolationLevel: { Serializable: "Serializable" } },
}));

import { POST } from "../route";

const ORG_A = "brand-1";
const ORG_B = "org-B";

const RAW_TOKEN = "regression-raw-token_ABC";
const TOKEN_HASH = createHash("sha256")
  .update(Buffer.from(RAW_TOKEN, "utf8"))
  .digest("hex");

function makeInvite(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv-1",
    token: TOKEN_HASH,
    tokenHash: TOKEN_HASH,
    vaEmail: "va@test.com",
    creatorUserId: "creator-1",
    expiresAt: new Date(Date.now() + 86_400_000),
    acceptedAt: null as Date | null,
    creator: {
      id: "creator-1",
      // ENTITLEMENT (spec Q17): a paying MAX creator, resolved via effectivePlan.
      plan: "MAX",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
      brandId: ORG_A as string | null,
      name: "Cleo Creator",
    },
    ...overrides,
  };
}

function accept(token = RAW_TOKEN) {
  return POST(new NextRequest("http://localhost", { method: "POST" }), {
    params: Promise.resolve({ token }),
  });
}

function armDb(invite: ReturnType<typeof makeInvite>) {
  mockTx.vaInvite.findUnique.mockImplementation(
    async (args: { where: { tokenHash?: string } }) =>
      args.where.tokenHash === invite.tokenHash ? invite : null,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  seatState.rows = [];
  mockRequireSession.mockResolvedValue({
    userId: "va-1",
    session: { user: { role: "CREATOR", email: "va@test.com" } },
    error: null,
  });
  mockTransaction.mockImplementation(
    async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
  );
  armDb(makeInvite());
  mockTx.vaAssignment.findUnique.mockResolvedValue(null);
  mockTx.vaAssignment.count.mockResolvedValue(0);
  mockTx.vaProfile.findUnique.mockResolvedValue(null);
  // WHERE-respecting fake over seatState.rows (mirrors seat-conflict.test.ts).
  mockTx.brandTeamMember.findFirst.mockImplementation(
    async ({
      where,
    }: {
      where: {
        userId?: string;
        role?: { in?: string[] };
        brandId?: { not?: string };
      };
    }) => {
      const hit = seatState.rows.find(
        (r) =>
          (where.userId === undefined || r.userId === where.userId) &&
          (where.role?.in === undefined || where.role.in.includes(r.role)) &&
          (where.brandId?.not === undefined || r.brandId !== where.brandId.not),
      );
      return hit ? { role: hit.role } : null;
    },
  );
  mockTx.vaInvite.updateMany.mockResolvedValue({ count: 1 });
  // Default user.findUnique: the ORG re-verify shape. The hoisted managed-
  // creator guard reads `.managedByVa` — absent here, so `isVaManagedCreator`
  // fails closed to "unmanaged" and an ordinary acceptor passes. The
  // managed-acceptor cases override this per-test. (Spec Q17: this guard used
  // to read `.plan === "ULTRA"`.)
  mockTx.user.findUnique.mockResolvedValue({
    brandName: "Acme Brand",
    name: "Acme",
    orgType: "BRAND",
  });
  mockAttach.mockResolvedValue({ status: "added", memberId: "m1" });
  mockNotifyAdded.mockResolvedValue(true);
});

/** No seat attach, no assignment, no invite claim, no added-email. */
function expectNothingConsumed() {
  expect(mockAttach).not.toHaveBeenCalled();
  expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
  expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
  expect(mockNotifyAdded).not.toHaveBeenCalled();
}

describe("accept — confined-seat guards precede the self-heal attach (the bypass fix)", () => {
  it("REGRESSION: self-heal must NOT bypass a cross-org HEAD_EDITOR seat — 409, invite unconsumed, no seat, assignment untouched", async () => {
    // An admin pre-assigned this VA in org A; that BrandTeamMember seat was later
    // removed (VaAssignment survives), and the account is now HEAD_EDITOR in org
    // B. The still-pending invite must fail closed — NOT remint the org-A seat.
    mockTx.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });
    seatState.rows = [{ userId: "va-1", brandId: ORG_B, role: "HEAD_EDITOR" }];

    const res = await accept();

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/editor on another Ripple team/i);
    // Side effects, not just the code: nothing was minted or consumed.
    expectNothingConsumed();
  });

  it("REGRESSION: self-heal must NOT bypass a cross-org VA seat — 409, nothing consumed", async () => {
    mockTx.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });
    seatState.rows = [{ userId: "va-1", brandId: ORG_B, role: "VA" }];

    const res = await accept();

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already a VA on another Ripple team/i);
    expectNothingConsumed();
  });

  it("REGRESSION: self-heal must NOT bypass the MANAGED-creator guard — 409, nothing consumed", async () => {
    mockTx.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });
    // Acceptor's OWN account is staff-managed (accepting would hard-confine them
    // to /va, locking them out of their own dashboard). Org re-verify (brand-1)
    // still returns the org. Spec Q17: MEMBERSHIP, not the deleted ULTRA plan.
    mockTx.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) =>
        args.where.id === "va-1"
          ? { managedByVa: { id: "va-assignment-1" } }
          : { brandName: "Acme Brand", name: "Acme", orgType: "BRAND" },
    );

    const res = await accept();

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/managed creator/i);
    expectNothingConsumed();
  });

  it("NON-REGRESSION: legitimate self-heal (VA has the assignment, no other seats, org-A seat missing) → 200, seat created, invite consumed exactly once", async () => {
    mockTx.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });
    seatState.rows = []; // no other confined seats anywhere
    mockAttach.mockResolvedValueOnce({ status: "added", memberId: "m2" }); // seat was missing → created

    const res = await accept();

    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled(); // no duplicate assignment
    expect(mockAttach).toHaveBeenCalledTimes(1);
    expect(mockAttach).toHaveBeenCalledWith(mockTx, {
      orgId: ORG_A,
      userId: "va-1",
      role: "VA",
    });
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", acceptedAt: null },
      data: { acceptedAt: expect.any(Date) },
    });
    expect(mockNotifyAdded).toHaveBeenCalledTimes(1); // genuinely new seat → one email
  });

  it("NON-REGRESSION: self-heal with a SAME-org non-VA (MANAGER) seat still yields the role-conflict 409 (attachTeamMemberTx not regressed)", async () => {
    mockTx.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });
    // A MANAGER seat in THIS org: not confined and same-org, so the cross-org
    // guard IGNORES it (proves no false-positive), and attachTeamMemberTx returns
    // role-conflict — the distinct 409 the route must preserve.
    seatState.rows = [{ userId: "va-1", brandId: ORG_A, role: "MANAGER" }];
    mockAttach.mockResolvedValueOnce({
      status: "role-conflict",
      memberId: "m1",
      existingRole: "MANAGER",
    });

    const res = await accept();

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/different staff role \(MANAGER\)/i);
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });
});

describe("accept — the collapsed guard also protects the FIRST-accept path", () => {
  it("first accept (no prior assignment, no other seats, non-ultra) → 200, all three rows written", async () => {
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledTimes(1);
    expect(mockAttach).toHaveBeenCalledTimes(1);
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
  });

  it("first accept 409s on a cross-org EDITOR seat, before any write", async () => {
    seatState.rows = [{ userId: "va-1", brandId: ORG_B, role: "EDITOR" }];
    const res = await accept();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/editor on another Ripple team/i);
    expectNothingConsumed();
  });

  it("first accept 409s on a cross-org VA seat, before any write", async () => {
    seatState.rows = [{ userId: "va-1", brandId: ORG_B, role: "VA" }];
    const res = await accept();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already a VA on another Ripple team/i);
    expectNothingConsumed();
  });

  it("first accept 409s on a MANAGED acceptor, before any write", async () => {
    mockTx.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) =>
        args.where.id === "va-1"
          ? { managedByVa: { id: "va-assignment-1" } }
          : { brandName: "Acme Brand", name: "Acme", orgType: "BRAND" },
    );
    const res = await accept();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/managed creator/i);
    expectNothingConsumed();
  });

  it("a SAME-org confined seat is NOT a cross-org conflict (scope proof): first accept still succeeds", async () => {
    // A VA seat in THIS org (brand-1) must NOT trip the cross-org guard — that is
    // the idempotent/legitimate same-org case, handled by attachTeamMemberTx.
    seatState.rows = [{ userId: "va-1", brandId: ORG_A, role: "VA" }];
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledTimes(1);
    // The cross-org probe explicitly excluded THIS org.
    expect(mockTx.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: {
        userId: "va-1",
        role: { in: ["VA", "EDITOR", "HEAD_EDITOR"] },
        brandId: { not: ORG_A },
        // The 2026-08-11 platform-org carve-out (lib/team/seat-conflict.ts).
        // ⛔ "VA" IS ABSENT FROM THE EXEMPT ROLES, WHICH IS WHY THIS ROUTE'S
        // GUARD STILL BITES: an Ultra VA seated in the Ripple platform org is
        // still a cross-org conflict, because /va resolves the oldest seat with
        // no platform preference. Only EDITOR pool seats are exempt.
        NOT: {
          AND: [
            { brand: { isPlatformOrg: true } },
            { role: { in: ["EDITOR", "HEAD_EDITOR"] } },
          ],
        },
      },
      select: { role: true },
    });
  });
});

describe("accept — double-submit consumes exactly once", () => {
  it("the SAME link accepted twice creates one assignment, one seat, and one acceptedAt claim", async () => {
    const state = { acceptedAt: null as Date | null };
    mockTx.vaInvite.findUnique.mockImplementation(
      async (args: { where: { tokenHash?: string } }) =>
        args.where.tokenHash === TOKEN_HASH
          ? makeInvite({ acceptedAt: state.acceptedAt })
          : null,
    );
    mockTx.vaInvite.updateMany.mockImplementation(async () => {
      if (state.acceptedAt) return { count: 0 };
      state.acceptedAt = new Date();
      return { count: 1 };
    });

    const first = await accept();
    const second = await accept();

    expect(first.status).toBe(200);
    // The second submit sees acceptedAt already set → 410 at the early guard,
    // long before any write.
    expect(second.status).toBe(410);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledTimes(1);
    expect(mockAttach).toHaveBeenCalledTimes(1);
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
    expect(mockNotifyAdded).toHaveBeenCalledTimes(1);
  });
});
