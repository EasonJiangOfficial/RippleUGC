/**
 * Tests for POST /api/admin/escrow/[brandId]/debt/repay (U6 fast-follow,
 * H12 step 4) — calls lib/escrow/debt.ts's repayBrandDebt directly,
 * single-admin, NOT the proposal queue.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const userFindUniqueMock = vi.hoisted(() => vi.fn());
const debtFindUniqueMock = vi.hoisted(() => vi.fn());
// D-6: the replay PRE-CHECK. The deterministic key is what makes a double-click
// SAFE (postLedgerEntryInTx dedupes on it); this lookup is what makes the replay
// HONEST to the admin — a 409 saying "already applied" instead of a 200 whose
// unchanged numbers read as a second successful repayment.
const ledgerEntryFindUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => userFindUniqueMock(...args) },
    escrowBrandDebt: { findUnique: (...args: unknown[]) => debtFindUniqueMock(...args) },
    escrowLedgerEntry: {
      findUnique: (...args: unknown[]) => ledgerEntryFindUniqueMock(...args),
    },
  },
}));

const repayBrandDebtMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/debt", () => ({
  repayBrandDebt: (...args: unknown[]) => repayBrandDebtMock(...args),
}));

const recordAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => recordAlertMock(...args),
  }),
);

import { POST } from "@/app/api/admin/escrow/[brandId]/debt/repay/route";
import { InvalidLedgerEntryError, StaleEscrowVersionError } from "@/lib/escrow/errors";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow/brand_1/debt/repay", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ brandId: "brand_1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  userFindUniqueMock.mockResolvedValue({ id: "brand_1", role: "BRAND" });
  debtFindUniqueMock.mockResolvedValue({
    id: "debt_1",
    brandId: "brand_1",
    escrowAccountId: "acct_1",
    amountCents: 500,
    status: "OPEN",
  });
  repayBrandDebtMock.mockResolvedValue({
    debt: { id: "debt_1", amountCents: 0, status: "RESOLVED" },
    ledgerEntry: { id: "entry_1", amountCents: 500, balanceAfterCents: 500 },
    account: { id: "acct_1", lifetimeDepositedCents: 0, lifetimePaidOutCents: 0 },
  });
  // Default: this repayment has never been applied before.
  ledgerEntryFindUniqueMock.mockResolvedValue(null);
});

describe("POST .../debt/repay — validation gates", () => {
  it("403s when not an admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(403);
    expect(repayBrandDebtMock).not.toHaveBeenCalled();
  });

  it("400s on a non-positive amountCents", async () => {
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 0 }), ctx);
    expect(res.status).toBe(400);
  });

  it("404s when the debt doesn't exist", async () => {
    debtFindUniqueMock.mockResolvedValueOnce(null);
    const res = await POST(makeReq({ debtId: "nope", amountCents: 500 }), ctx);
    expect(res.status).toBe(404);
  });

  it("404s when the debt belongs to a DIFFERENT brand than the route's [brandId]", async () => {
    debtFindUniqueMock.mockResolvedValueOnce({
      id: "debt_1",
      brandId: "some_other_brand",
      escrowAccountId: "acct_1",
      amountCents: 500,
      status: "OPEN",
    });
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(404);
    expect(repayBrandDebtMock).not.toHaveBeenCalled();
  });

  it("409s when the debt is already RESOLVED", async () => {
    debtFindUniqueMock.mockResolvedValueOnce({
      id: "debt_1",
      brandId: "brand_1",
      escrowAccountId: "acct_1",
      amountCents: 0,
      status: "RESOLVED",
    });
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(409);
    expect(repayBrandDebtMock).not.toHaveBeenCalled();
  });
});

type RepayCall = {
  debtId: string;
  amountCents: number;
  idempotencyKey: string;
  createdById: string;
};
const repayCall = (i = 0) => repayBrandDebtMock.mock.calls[i][0] as RepayCall;

/** A PARTIAL repayment: the debt is 500c and only 200c comes back, so the row
 *  stays OPEN — which is exactly why the `status !== "OPEN"` → 409 gate cannot
 *  save this path. See the D-6 block below. */
const PARTIAL = { debtId: "debt_1", amountCents: 200 };

describe("POST .../debt/repay — happy path", () => {
  it("calls repayBrandDebt with the acting admin, alerts, and returns the updated rows", async () => {
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(200);
    expect(repayBrandDebtMock).toHaveBeenCalledTimes(1);
    expect(repayCall().debtId).toBe("debt_1");
    expect(repayCall().amountCents).toBe(500);
    expect(repayCall().createdById).toBe("admin_1");
    expect(repayCall().idempotencyKey).toMatch(/^debt-repay:/);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as { debt: { status: string } };
    expect(body.debt.status).toBe("RESOLVED");
  });
});

/**
 * ═══ D-6 — A PARTIAL REPAYMENT USED TO MINT REAL BALANCE ON A DOUBLE-CLICK ══
 *
 * This block REPLACES the assertion that used to live in the happy path above:
 * `expect(call.idempotencyKey).toMatch(/^debt-repay:/)` under the title "calls
 * repayBrandDebt with a FRESH idempotency key". That assertion codified the
 * bug. `debt-repay:${randomUUID()}` is a different key on every request, so
 * `postLedgerEntryInTx` never recognised a replay, `posted.duplicate` was
 * unreachable, and `repayBrandDebtInTx`'s duplicate short-circuit — written
 * specifically to stop a second credit — could not fire.
 *
 * The `status !== "OPEN"` → 409 gate makes a FULL repayment safe by accident:
 * the first call resolves the debt, so the second is refused. A PARTIAL
 * repayment leaves the debt OPEN, so a double-click or a client retry sailed
 * straight through and credited `availableCents` TWICE from ONE real payment.
 *
 * The key is now DERIVED from the request, so the same repayment is the same
 * key. The assertion is inverted, not deleted: it now proves determinism.
 */
describe("POST .../debt/repay — D-6: the idempotency key is deterministic", () => {
  it("derives the SAME key for the same repayment, so a replay is recognisable", async () => {
    debtFindUniqueMock.mockResolvedValue({
      id: "debt_1",
      brandId: "brand_1",
      escrowAccountId: "acct_1",
      amountCents: 500,
      status: "OPEN",
    });

    await POST(makeReq(PARTIAL), ctx);
    await POST(makeReq(PARTIAL), ctx);

    expect(repayBrandDebtMock).toHaveBeenCalledTimes(2);
    expect(repayCall(0).idempotencyKey).toMatch(/^debt-repay:/);
    // ⛔ THE INVERTED ASSERTION. This was `randomUUID()` and therefore always
    // different — which is precisely what made the double-credit reachable.
    expect(repayCall(1).idempotencyKey).toBe(repayCall(0).idempotencyKey);
  });

  it("a DIFFERENT amount is a different repayment, and gets a different key", async () => {
    await POST(makeReq({ debtId: "debt_1", amountCents: 200 }), ctx);
    await POST(makeReq({ debtId: "debt_1", amountCents: 300 }), ctx);

    expect(repayCall(1).idempotencyKey).not.toBe(repayCall(0).idempotencyKey);
  });

  it("a DIFFERENT debt gets a different key", async () => {
    await POST(makeReq({ debtId: "debt_1", amountCents: 200 }), ctx);
    debtFindUniqueMock.mockResolvedValueOnce({
      id: "debt_2",
      brandId: "brand_1",
      escrowAccountId: "acct_1",
      amountCents: 500,
      status: "OPEN",
    });
    await POST(makeReq({ debtId: "debt_2", amountCents: 200 }), ctx);

    expect(repayCall(1).idempotencyKey).not.toBe(repayCall(0).idempotencyKey);
  });

  it("honours a caller-supplied idempotencyKey — the escape hatch for a genuine second repayment", async () => {
    // Same shape as POST /api/brand/escrow/deposit, which has required a
    // client-generated key on its money-moving route since U2. Here it is
    // OPTIONAL so the existing admin panel keeps working, but supplying one is
    // how an admin says "this really is a SECOND repayment of the same amount".
    await POST(makeReq({ ...PARTIAL, idempotencyKey: "second-payment-0001" }), ctx);
    await POST(makeReq({ ...PARTIAL, idempotencyKey: "second-payment-0002" }), ctx);

    expect(repayCall(0).idempotencyKey).toContain("second-payment-0001");
    expect(repayCall(1).idempotencyKey).not.toBe(repayCall(0).idempotencyKey);
  });
});

describe("POST .../debt/repay — D-6: a recognised replay is refused, not silently re-applied", () => {
  it("409s when a ledger entry already exists for this key, and never calls repayBrandDebt", async () => {
    ledgerEntryFindUniqueMock.mockResolvedValue({
      id: "entry_1",
      idempotencyKey: "debt-repay:debt_1:200:admin_1",
    });

    const res = await POST(makeReq(PARTIAL), ctx);

    expect(res.status).toBe(409);
    // ⛔ The whole point: one real payment, one credit.
    expect(repayBrandDebtMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/already/i);
  });

  it("looks the replay up by the SAME key it would repay under", async () => {
    await POST(makeReq(PARTIAL), ctx);

    const probed = (
      ledgerEntryFindUniqueMock.mock.calls[0][0] as {
        where: { idempotencyKey: string };
      }
    ).where.idempotencyKey;
    expect(probed).toBe(repayCall().idempotencyKey);
  });
});

describe("POST .../debt/repay — error mapping", () => {
  it("maps InvalidLedgerEntryError -> 400", async () => {
    repayBrandDebtMock.mockRejectedValueOnce(new InvalidLedgerEntryError("bad"));
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(400);
  });

  it("maps StaleEscrowVersionError -> 409", async () => {
    repayBrandDebtMock.mockRejectedValueOnce(new StaleEscrowVersionError("acct_1"));
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(409);
  });
});
