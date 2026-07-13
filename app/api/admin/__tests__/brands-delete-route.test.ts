/**
 * Tests for DELETE /api/admin/brands — admin-only brand deletion.
 *
 * Regression guard for the "Delete brand button does nothing" bug: a brand
 * owns Payment.brandId ("BrandPayments") and PayCycle.brandId ("BrandPayCycles")
 * rows whose FKs are NOT onDelete: Cascade, so a naive prisma.user.delete()
 * raises a Postgres foreign-key RESTRICT (Prisma P2003) → 500 → the button
 * silently fails. The handler must clear that brand-owned pay ledger FIRST,
 * inside one transaction, then delete the account.
 *
 * Coverage:
 *   - happy path (brand with no pay ledger) → 200 { ok: true }
 *   - brand WITH dependencies → ledger cleared BEFORE the account (survives the
 *     FK RESTRICT that a naive delete would hit)
 *   - money-safety: ledger deletes are scoped to brandId ONLY, never creatorId
 *   - unknown brand → 404, nothing deleted, Stripe never touched
 *   - a non-BRAND user id (a creator) → 404, nothing deleted
 *   - missing id → 400
 *   - non-admin caller → 403 (delegates to requireAdmin), nothing deleted
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Stripe cancellation mock ────────────────────────────────────────────────
const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...args: unknown[]) =>
    cancelStripeSubscriptionMock(...args),
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const findUniqueMock = vi.hoisted(() => vi.fn());
const userDeleteMock = vi.hoisted(() => vi.fn());
const paymentDeleteManyMock = vi.hoisted(() => vi.fn());
const payCycleDeleteManyMock = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());
const payoutTransferCountMock = vi.hoisted(() => vi.fn());
const payCycleFundingCountMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      // create is unused by DELETE but present so the module's POST path (which
      // shares this mock) still resolves if it is ever touched.
      create: vi.fn(),
      delete: (...args: unknown[]) => userDeleteMock(...args),
    },
    payment: { deleteMany: (...args: unknown[]) => paymentDeleteManyMock(...args) },
    payCycle: { deleteMany: (...args: unknown[]) => payCycleDeleteManyMock(...args) },
    // In-flight-payout guard (money-safety) — counted BEFORE any delete.
    payoutTransfer: { count: (...args: unknown[]) => payoutTransferCountMock(...args) },
    payCycleFunding: { count: (...args: unknown[]) => payCycleFundingCountMock(...args) },
    $transaction: (...args: unknown[]) => transactionMock(...args),
  },
}));

// ─── bcrypt mock (module-level import in the route) ──────────────────────────
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn(async () => "hashed-pw") },
}));

// Import AFTER mocks so the route picks them up.
import { DELETE } from "@/app/api/admin/brands/route";

const BRAND_ID = "brand-1";

// A tx client that routes every call back to the same spies so we can assert
// call order + args regardless of interactive-transaction wrapping.
type TxCb = (tx: {
  payment: { deleteMany: (...a: unknown[]) => unknown };
  payCycle: { deleteMany: (...a: unknown[]) => unknown };
  user: { delete: (...a: unknown[]) => unknown };
}) => unknown;

function makeDeleteReq(id?: string): NextRequest {
  const url = id
    ? `http://localhost/api/admin/brands?id=${id}`
    : "http://localhost/api/admin/brands";
  return new NextRequest(url, { method: "DELETE" });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findUniqueMock.mockResolvedValue({ id: BRAND_ID, role: "BRAND", brandName: "Acme" });
  cancelStripeSubscriptionMock.mockResolvedValue(undefined);
  payoutTransferCountMock.mockResolvedValue(0);
  payCycleFundingCountMock.mockResolvedValue(0);
  paymentDeleteManyMock.mockResolvedValue({ count: 0 });
  payCycleDeleteManyMock.mockResolvedValue({ count: 0 });
  userDeleteMock.mockResolvedValue({ id: BRAND_ID });
  transactionMock.mockImplementation(async (cb: TxCb) =>
    cb({
      payment: { deleteMany: (...a: unknown[]) => paymentDeleteManyMock(...a) },
      payCycle: { deleteMany: (...a: unknown[]) => payCycleDeleteManyMock(...a) },
      user: { delete: (...a: unknown[]) => userDeleteMock(...a) },
    }),
  );
});

describe("DELETE /api/admin/brands — happy path", () => {
  it("deletes a brand with no pay ledger and returns { ok: true }", async () => {
    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    expect(cancelStripeSubscriptionMock).toHaveBeenCalledWith(BRAND_ID);
    expect(paymentDeleteManyMock).toHaveBeenCalledWith({ where: { brandId: BRAND_ID } });
    expect(payCycleDeleteManyMock).toHaveBeenCalledWith({ where: { brandId: BRAND_ID } });
    expect(userDeleteMock).toHaveBeenCalledWith({ where: { id: BRAND_ID } });
  });
});

describe("DELETE /api/admin/brands — brand with dependencies (FK RESTRICT)", () => {
  it("clears the brand-owned pay ledger BEFORE the account so the FK RESTRICT never blocks the delete", async () => {
    // Simulate Postgres: Payment.brandId / PayCycle.brandId are NOT
    // onDelete: Cascade, so deleting the User while those rows exist raises a
    // foreign-key violation. user.delete throws unless BOTH ledgers were
    // cleared first — exactly what a naive prisma.user.delete() would hit.
    let paymentsCleared = false;
    let payCyclesCleared = false;
    paymentDeleteManyMock.mockImplementation(async () => {
      paymentsCleared = true;
      return { count: 3 };
    });
    payCycleDeleteManyMock.mockImplementation(async () => {
      payCyclesCleared = true;
      return { count: 2 };
    });
    userDeleteMock.mockImplementation(async () => {
      if (!paymentsCleared || !payCyclesCleared) {
        throw new Error(
          "Foreign key constraint failed on the field: `Payment_brandId_fkey`",
        );
      }
      return { id: BRAND_ID };
    });

    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    expect(paymentDeleteManyMock).toHaveBeenCalledTimes(1);
    expect(payCycleDeleteManyMock).toHaveBeenCalledTimes(1);
    expect(userDeleteMock).toHaveBeenCalledTimes(1);

    // Both ledger deletes must precede the account delete.
    const payAt = paymentDeleteManyMock.mock.invocationCallOrder[0];
    const cycleAt = payCycleDeleteManyMock.mock.invocationCallOrder[0];
    const userAt = userDeleteMock.mock.invocationCallOrder[0];
    expect(payAt).toBeLessThan(userAt);
    expect(cycleAt).toBeLessThan(userAt);
  });

  it("runs the whole deletion inside a single transaction", async () => {
    await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(transactionMock).toHaveBeenCalledTimes(1);
  });
});

describe("DELETE /api/admin/brands — money safety", () => {
  it("scopes ledger deletes to brandId only (never the creator's own pay rows)", async () => {
    await DELETE(makeDeleteReq(BRAND_ID), undefined);

    // Exact-match the where clause: a creatorId filter would (wrongly) delete a
    // creator's payment history. It must be brandId-only.
    expect(paymentDeleteManyMock).toHaveBeenCalledWith({ where: { brandId: BRAND_ID } });
    expect(payCycleDeleteManyMock).toHaveBeenCalledWith({ where: { brandId: BRAND_ID } });

    const paymentArg = paymentDeleteManyMock.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(paymentArg.where).not.toHaveProperty("creatorId");
  });
});

describe("DELETE /api/admin/brands — in-flight payout guard (money-safety)", () => {
  it("refuses (409) when a creator payout is actively PROCESSING and deletes NOTHING", async () => {
    payoutTransferCountMock.mockResolvedValue(1);

    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(409);
    expect(String((await res.json()).error)).toMatch(/in-flight/i);

    // Money is still moving → no cancel, no delete, no transaction.
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
    // Guard queries the RIGHT status via the pay cycle's brand.
    expect(payoutTransferCountMock).toHaveBeenCalledWith({
      where: { payCycle: { brandId: BRAND_ID }, transferStatus: "PROCESSING" },
    });
  });

  it("refuses (409) when brand funding is PAYMENT_PROCESSING / FUNDS_AVAILABLE", async () => {
    payCycleFundingCountMock.mockResolvedValue(1);

    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(409);
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
    expect(payCycleFundingCountMock).toHaveBeenCalledWith({
      where: {
        brandId: BRAND_ID,
        status: { in: ["PAYMENT_PROCESSING", "FUNDS_AVAILABLE"] },
      },
    });
  });

  it("proceeds to delete when nothing is in-flight (both counts 0)", async () => {
    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(200);
    expect(userDeleteMock).toHaveBeenCalledWith({ where: { id: BRAND_ID } });
  });
});

describe("DELETE /api/admin/brands — guards", () => {
  it("returns 404 for an unknown brand and deletes nothing", async () => {
    findUniqueMock.mockResolvedValueOnce(null);
    const res = await DELETE(makeDeleteReq("does-not-exist"), undefined);
    expect(res.status).toBe(404);

    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(paymentDeleteManyMock).not.toHaveBeenCalled();
    expect(payCycleDeleteManyMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the id belongs to a non-brand user (a creator) and deletes nothing", async () => {
    findUniqueMock.mockResolvedValueOnce({ id: "creator-9", role: "CREATOR" });
    const res = await DELETE(makeDeleteReq("creator-9"), undefined);
    expect(res.status).toBe(404);

    expect(transactionMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
    expect(paymentDeleteManyMock).not.toHaveBeenCalled();
  });

  it("returns 400 when no id is provided and deletes nothing", async () => {
    const res = await DELETE(makeDeleteReq(), undefined);
    expect(res.status).toBe(400);

    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-admin caller (delegates to requireAdmin) and deletes nothing", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });

    const res = await DELETE(makeDeleteReq(BRAND_ID), undefined);
    expect(res.status).toBe(403);

    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
  });
});
