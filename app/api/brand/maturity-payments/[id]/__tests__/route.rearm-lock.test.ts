/**
 * Round 3 (M1) — PIN THE LOCK, not just the arithmetic.
 *
 * The PATCH re-arm over-commit guard's entire race-safety argument is that it
 * takes the SAME per-campaign advisory lock the SOLE minter of
 * PayCycleMaturityPayment rows (`settleCycleMaturity`) takes, on the SAME key,
 * as the FIRST statement of its transaction — before any read whose result it
 * acts on. Until this file existed that argument lived only in a doc comment: a
 * verifier swapped `acquirePayCycleBoundaryLock(tx, campaignId)` for
 * `acquirePayCycleBoundaryLock(tx, "WRONG-CAMPAIGN-ID")` and all four maturity
 * suites still passed. A wrong key, a key derived from brandId/payCycleId, or a
 * lock moved AFTER the reads were all invisible.
 *
 * So this suite uses the REAL `acquirePayCycleBoundaryLock` (NOT mocked — the
 * campaignId → `pay-cycle-boundary:<id>` key derivation is part of what must be
 * pinned) against a fake prisma whose `$transaction` hands the callback a
 * DISTINCT tx client. Every tx-scoped statement — the advisory lock's
 * `$executeRaw` included — appends to one ordered log, so both "which key" and
 * "in what order" become assertable facts.
 *
 * Deliberately NOT asserted here: the guard's arithmetic (route.test.ts) or its
 * interaction with the real engine (route.rearm-overcommit.integration.test.ts).
 * This file's only job is the lock.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const BRAND_ID = "brand-1";
const CAMPAIGN_ID = "camp-1";
const PAY_CYCLE_ID = "pc-1";
const SETTLEMENT_ID = "settle-1";
const PAYMENT_ID = "mp-1";
// The four ids above are pairwise DISTINCT on purpose: a lock accidentally
// keyed on the brand, the pay cycle, the settlement or the payment produces a
// different key string and fails the assertions below.

/** Ordered log of every statement issued INSIDE the guard's transaction. */
const txCalls = vi.hoisted(() => [] as string[]);

const mockOwedCents = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<number>>(async () => {
    txCalls.push("owed:computeMaturitySettlementOwedCentsForCreator");
    return Number.MAX_SAFE_INTEGER;
  }),
);

const mockPrisma = vi.hoisted(() => {
  // The tx client the callback receives. Separate object from the outer client
  // so the route's PRE-lock reads can never leak into the ordered log.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tx: any = {
    // Implementations are (re)installed in beforeEach, once the module graph —
    // and with it a real Prisma.Decimal — is available.
    payCycleMaturityPayment: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    // The escrow HEADROOM half of the guard. It must run under the SAME lock as
    // the owed half — reading the reservation outside it would re-open the
    // TOCTOU on the escrow side that the owed side closes on the ledger side —
    // so both delegates are logged and pinned in the ordered shape below.
    escrowLedgerEntry: { findMany: vi.fn() },
    escrowMaturityReservation: { findUnique: vi.fn() },
    // The REAL acquirePayCycleBoundaryLock routes through this. Record the
    // interpolated lock KEY, which is what makes a wrong campaignId visible.
    $executeRaw: vi.fn(),
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mp: any = {
    __tx: tx,
    payCycleMaturityPayment: {
      // PRE-lock read (outside the tx) — intentionally NOT logged.
      findFirst: vi.fn(async () => ({
        brandId: BRAND_ID,
        creatorId: "creator-1",
        recipientFingerprint: null,
        settlement: {
          payCycleId: PAY_CYCLE_ID,
          payCycle: { campaignId: CAMPAIGN_ID },
        },
      })),
      findUniqueOrThrow: vi.fn(async () => ({
        id: PAYMENT_ID,
        status: "PENDING",
        amount: 250,
        creator: { id: "creator-1", name: "Jane", email: "jane@example.com" },
      })),
    },
    creatorPayoutInfo: { findUnique: vi.fn(async () => null) },
    $transaction: vi.fn(async (fn: (client: unknown) => unknown) => {
      txCalls.length = 0; // the log covers exactly one transaction
      return fn(tx);
    }),
  };
  return mp;
});

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: async () => ({
    brandId: BRAND_ID,
    teamRole: "OWNER" as const,
    error: null,
  }),
}));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/community", () => ({ blockIfCommunityOrg: async () => null }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: vi.fn(), encrypt: vi.fn((v: string) => v) }));
vi.mock("@/lib/payout/recipient-fingerprint", () => ({ recipientFingerprint: vi.fn() }));
vi.mock("@/lib/pay-cycle-service", () => ({
  computeMaturitySettlementOwedCentsForCreator: (...a: unknown[]) => mockOwedCents(...a),
}));
// NOTE: @/lib/pay-cycle-boundary-lock is deliberately NOT mocked.

import { PATCH } from "@/app/api/brand/maturity-payments/[id]/route";
import { payCycleBoundaryLockKey } from "@/lib/pay-cycle-boundary-lock";
import { Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";

function patchReArm(id: string) {
  const req = { json: async () => ({ status: "PENDING" }) } as unknown as NextRequest;
  return PATCH(req, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  txCalls.length = 0;
  mockOwedCents.mockImplementation(async () => {
    txCalls.push("owed:computeMaturitySettlementOwedCentsForCreator");
    return Number.MAX_SAFE_INTEGER;
  });
  // Real Decimal now that the module graph is loaded.
  mockPrisma.__tx.payCycleMaturityPayment.findFirst.mockImplementation(async () => {
    txCalls.push("read:payment.findFirst");
    return {
      status: "FAILED",
      settlementId: SETTLEMENT_ID,
      amount: new Prisma.Decimal("2.50"),
      creatorId: "creator-1",
    };
  });
  mockPrisma.__tx.payCycleMaturityPayment.findMany.mockImplementation(async () => {
    txCalls.push("read:payment.findMany");
    return [];
  });
  mockPrisma.__tx.payCycleMaturityPayment.updateMany.mockImplementation(async () => {
    txCalls.push("write:payment.updateMany");
    return { count: 1 };
  });
  // No per-payment legs → the row is still FUNDED by the settle-time consume,
  // so the headroom check short-circuits without reading the reservation. The
  // reservation delegate is stubbed anyway (a legs fixture would reach it) and
  // its absence from the ordered log below is therefore meaningful, not luck.
  mockPrisma.__tx.escrowLedgerEntry.findMany.mockImplementation(async () => {
    txCalls.push("read:escrowLedgerEntry.findMany");
    return [];
  });
  mockPrisma.__tx.escrowMaturityReservation.findUnique.mockImplementation(async () => {
    txCalls.push("read:escrowMaturityReservation.findUnique");
    return null;
  });
  mockPrisma.__tx.$executeRaw.mockImplementation(async (sql: { values?: unknown[] }) => {
    txCalls.push(`lock:${String(sql?.values?.[0] ?? "<no-key>")}`);
    return 0;
  });
});

describe("PATCH re-arm — boundary lock (round 3, M1)", () => {
  it("takes the advisory lock on the settlement's OWN pay cycle's campaignId — the same key settleCycleMaturity mints under", async () => {
    const res = await patchReArm(PAYMENT_ID);
    expect(res.status).toBe(200);

    const lockEntries = txCalls.filter((c) => c.startsWith("lock:"));
    expect(lockEntries).toEqual([`lock:${payCycleBoundaryLockKey(CAMPAIGN_ID)}`]);
    // Spelled out, so the intent survives a refactor of the key helper: the key
    // is derived from the CAMPAIGN, not the brand / pay cycle / settlement /
    // payment id, and it is the campaign of THIS payment's own settlement.
    expect(lockEntries[0]).toBe("lock:pay-cycle-boundary:camp-1");
    expect(lockEntries[0]).not.toContain(BRAND_ID);
    expect(lockEntries[0]).not.toContain(PAY_CYCLE_ID);
    expect(lockEntries[0]).not.toContain(SETTLEMENT_ID);
  });

  it("takes it as the FIRST statement of the transaction — before ANY read of payment or settlement state", async () => {
    const res = await patchReArm(PAYMENT_ID);
    expect(res.status).toBe(200);

    // The whole guard must run under the lock, so the lock cannot merely be
    // present — it has to come first. Nothing may be read before it.
    expect(txCalls[0]).toBe(`lock:${payCycleBoundaryLockKey(CAMPAIGN_ID)}`);
    expect(txCalls.indexOf("read:payment.findFirst")).toBeGreaterThan(0);
    expect(
      txCalls.indexOf("owed:computeMaturitySettlementOwedCentsForCreator"),
    ).toBeGreaterThan(0);
    expect(txCalls.indexOf("read:payment.findMany")).toBeGreaterThan(0);
    expect(txCalls.indexOf("read:escrowLedgerEntry.findMany")).toBeGreaterThan(0);
    expect(txCalls.indexOf("write:payment.updateMany")).toBeGreaterThan(0);

    // Full expected shape of one guarded re-arm, in order. The escrow headroom
    // read sits between the owed comparison and the flip — inside this one
    // lock, and taking NO lock of its own (there is no second `lock:` entry),
    // which is what keeps the repo-wide boundary → escrow-account ordering
    // impossible to invert from this route.
    expect(txCalls).toEqual([
      `lock:${payCycleBoundaryLockKey(CAMPAIGN_ID)}`,
      "read:payment.findFirst",
      "owed:computeMaturitySettlementOwedCentsForCreator",
      "read:payment.findMany",
      "read:escrowLedgerEntry.findMany",
      "write:payment.updateMany",
    ]);
  });

  it("recomputes owed INSIDE the locked transaction, against the tx client (never the top-level prisma)", async () => {
    await patchReArm(PAYMENT_ID);
    // A read of owed on the outer client would escape the lock and re-open the
    // TOCTOU the guard exists to close.
    expect(mockOwedCents).toHaveBeenCalledWith(PAY_CYCLE_ID, "creator-1", mockPrisma.__tx);
  });
});
