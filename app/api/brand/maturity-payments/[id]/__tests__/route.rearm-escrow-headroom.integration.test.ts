/**
 * PATCH re-arm — the ESCROW HEADROOM half of the guard, end to end against the
 * REAL escrow primitives (F1, fix 2).
 *
 * route.rearm-overcommit.integration.test.ts proves the OWED half against the
 * real engine, but every payment it seeds is `escrowBacked: false`, so no
 * fixture in this repo had ever driven the guard's escrow read. This file wires
 * the REAL PATCH route + REAL `maturity-dispatch`/`maturity-reservation` against
 * one stateful in-memory escrow store and mocks ONLY the owed ceiling — so the
 * reservation's own arithmetic is what decides each outcome, and the owed half
 * is deliberately held wide open (a generous ceiling) to isolate the new one.
 *
 * WHY the guard needs an escrow read at all: being OWED the money and the
 * reservation still HOLDING it came apart under rolling settlement. A failed
 * escrow-backed payout's cents are credited BACK into the settlement's
 * reservation, and `evaluateMaturityWaveGate` cannot tell those re-opened cents
 * from free headroom — so a later wave spends them. Owed still says yes; the
 * reservation says there is nothing left. Re-arming then produces a PENDING row
 * whose retry can only ever be refused at dispatch.
 *
 * The interleaving below is the verifier's, up to the re-arm:
 *   T1  wave 1 owes $30  → reservation 3000, consumed 3000, P1 escrowBacked
 *   T2  P1 definitively rejected → reversal re-opens 3000 (OPEN, remaining 3000)
 *   T3  wave 2 owes $100 → grows to 10000 and consumes ALL of it (remaining 0)
 *   T5  owner re-arms P1 → MUST be refused, not left for dispatch to catch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakePrisma } from "@/lib/escrow/__tests__/fake-prisma";

const ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const SETTLEMENT_ID = "settle-1";
const PAY_CYCLE_ID = "pc-1";
const CAMPAIGN_ID = "camp-1";
const PAYMENT_ID = "mp-p1";

const fake = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get(_t, prop) {
        return (fake.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));

const mockRequireBrandSession = vi.hoisted(() =>
  vi.fn(async () => ({ brandId: BRAND_ID, teamRole: "OWNER" as const, error: null })),
);
/** The OWED ceiling, in cents. Held generous on purpose — this suite is about
 * what the RESERVATION can still fund, not about what the engine owes. */
const mockOwedCents = vi.hoisted(() => vi.fn(async () => 15_000));

vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: () => mockRequireBrandSession() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/community", () => ({ blockIfCommunityOrg: async () => null }));
vi.mock("@/lib/encrypt", () => ({ decrypt: vi.fn(), encrypt: vi.fn((v: string) => v) }));
vi.mock("@/lib/payout/recipient-fingerprint", () => ({ recipientFingerprint: vi.fn() }));
vi.mock("@/lib/pay-cycle-service", () => ({
  computeMaturitySettlementOwedCentsForCreator: (...a: unknown[]) =>
    (mockOwedCents as unknown as (...a: unknown[]) => Promise<number>)(...a),
}));

// REAL route (+ real boundary lock, real escrow primitives) under the fake store.
import { PATCH } from "@/app/api/brand/maturity-payments/[id]/route";
import { postLedgerEntry } from "@/lib/escrow/ledger";
import {
  createEscrowMaturityReservationInTx,
  growEscrowMaturityReservationInTx,
  postMaturityPayoutLedgerEntryInTx,
} from "@/lib/escrow/maturity-reservation";
import { reopenMaturityEscrowOnFailure } from "@/lib/escrow/maturity-dispatch";
import { NextRequest } from "next/server";

let fp: ReturnType<typeof createFakePrisma>;
let escrowAccountId: string;

function makeRequest(): NextRequest {
  return new NextRequest(`http://localhost/api/brand/maturity-payments/${PAYMENT_ID}`, {
    method: "PATCH",
    body: JSON.stringify({ status: "PENDING" }),
    headers: { "content-type": "application/json" },
  });
}
const params = { params: Promise.resolve({ id: PAYMENT_ID }) };

async function reservation() {
  return fp.client.escrowMaturityReservation.findUnique({
    where: { settlementId: SETTLEMENT_ID },
  });
}
async function payment() {
  return fp.client.payCycleMaturityPayment.findUnique({ where: { id: PAYMENT_ID } });
}

/** A LATER settlement wave: grow the shared reservation by `growByCents`, then
 * consume `consumeCents` of it under that wave's own ledger key. Exactly what
 * `evaluateMaturityWaveGate` + `settleCycleMaturity` do, minus the engine. */
async function laterWave(growByCents: number, consumeCents: number) {
  if (growByCents > 0) {
    await growEscrowMaturityReservationInTx(fp.tx, {
      escrowAccountId,
      settlementId: SETTLEMENT_ID,
      additionalCents: growByCents,
    });
  }
  await postMaturityPayoutLedgerEntryInTx(fp.tx, {
    escrowAccountId,
    settlementId: SETTLEMENT_ID,
    amountCents: consumeCents,
    idempotencyKey: `maturity-settle:${SETTLEMENT_ID}:2`,
    refType: "PayCycleMaturitySettlement",
    refId: SETTLEMENT_ID,
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
  mockOwedCents.mockResolvedValue(15_000);
  fp = createFakePrisma();

  // Delegates the PATCH route needs that the escrow fake does not model. They
  // are added ONTO `fp.client` (not a spread copy) so the fake's `$transaction`
  // — which hands the primitives that same object — sees them too.
  const mp = fp.client.payCycleMaturityPayment as unknown as Record<string, unknown>;
  const baseFindFirst = fp.client.payCycleMaturityPayment.findFirst;
  mp.findFirst = async (args: { where: { id?: string; brandId?: string } }) => {
    const row = await baseFindFirst(args);
    if (!row) return null;
    // The pre-lock read selects the settlement's pay cycle + campaign (the
    // boundary-lock key); the under-lock re-read selects scalars only.
    return {
      ...row,
      settlement: { payCycleId: PAY_CYCLE_ID, payCycle: { campaignId: CAMPAIGN_ID } },
    };
  };
  mp.findMany = async ({
    where,
  }: {
    where: { settlementId: string; creatorId?: string | null; status?: { not?: string } };
  }) => {
    const out = [];
    for (const r of fp.maturityPayments.values()) {
      if (r.settlementId !== where.settlementId) continue;
      if (where.creatorId !== undefined && (r.creatorId ?? null) !== where.creatorId) continue;
      if (where.status?.not !== undefined && r.status === where.status.not) continue;
      out.push({ ...r });
    }
    return out;
  };
  mp.findUniqueOrThrow = async ({ where }: { where: { id: string } }) => {
    const row = fp.maturityPayments.get(where.id);
    if (!row) throw new Error("fake findUniqueOrThrow: not found");
    return { ...row, creator: { id: CREATOR_ID, name: "Jane", email: "jane@example.com" } };
  };
  fake.current = fp.client;

  // ── T1: brand funded, wave 1 reserves + consumes P1's $30 at settle time.
  const account = await fp.client.escrowAccount.create({ data: { brandId: BRAND_ID } });
  escrowAccountId = account.id;
  await postLedgerEntry({
    escrowAccountId,
    type: "DEPOSIT",
    amountCents: 100_000,
    idempotencyKey: "seed-deposit",
  });
  await createEscrowMaturityReservationInTx(fp.tx, {
    escrowAccountId,
    settlementId: SETTLEMENT_ID,
    amountCents: 3_000,
  });
  await postMaturityPayoutLedgerEntryInTx(fp.tx, {
    escrowAccountId,
    settlementId: SETTLEMENT_ID,
    amountCents: 3_000,
    idempotencyKey: `maturity-settle:${SETTLEMENT_ID}:1`,
    refType: "PayCycleMaturitySettlement",
    refId: SETTLEMENT_ID,
  });
  await fp.client.payCycleMaturityPayment.create({
    data: {
      id: PAYMENT_ID,
      settlementId: SETTLEMENT_ID,
      brandId: BRAND_ID,
      creatorId: CREATOR_ID,
      amount: 30,
      currency: "USD",
      method: "WISE",
      status: "FAILED",
      escrowBacked: true,
    },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** T2 — the definitive dispatch failure that hands P1's cents back. */
async function reverseP1() {
  await reopenMaturityEscrowOnFailure({
    maturityPaymentId: PAYMENT_ID,
    escrowAccountId,
    settlementId: SETTLEMENT_ID,
    amountCents: 3_000,
  });
}

describe("PATCH re-arm — escrow headroom guard", () => {
  it("REFUSES the re-arm when a later wave absorbed the reversal's cents (T1–T5)", async () => {
    await reverseP1();
    await laterWave(7_000, 10_000); // reservation 10000/10000 → remaining 0

    const res = await PATCH(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("ESCROW_UNFUNDED");
    expect(body.reservationRemainingCents).toBe(0);
    expect(body.requiredCents).toBe(3_000);
    // The owed half PASSED — 3000 + 0 live rows ≤ 15000 — so this refusal came
    // from the escrow read alone. Without it the row would be PENDING here.
    expect((await payment())!.status).toBe("FAILED");
    // And the guard is READ-ONLY: it never touches escrow state.
    expect((await reservation())!.consumedCents).toBe(10_000);
  });

  it("REFUSES a PARTIAL absorption too — headroom below the row's own amount is not enough", async () => {
    await reverseP1();
    await laterWave(7_000, 8_500); // remaining 1500 < the row's 3000

    const res = await PATCH(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("ESCROW_UNFUNDED");
    expect(body.reservationRemainingCents).toBe(1_500);
    expect((await payment())!.status).toBe("FAILED");
  });

  it("ALLOWS the re-arm when the reversal's cents are still sitting in the reservation", async () => {
    await reverseP1(); // remaining 3000, nothing consumed them

    const res = await PATCH(makeRequest(), params);

    expect(res.status).toBe(200);
    expect((await payment())!.status).toBe("PENDING");
    expect((await payment())!.failureReason).toBeNull();
    // Untouched: re-consuming is the DISPATCH route's job, before its send.
    expect((await reservation())!.consumedCents).toBe(0);
    expect((await reservation())!.status).toBe("OPEN");
  });

  it("ALLOWS a row whose escrow debit still STANDS, even with zero remaining", async () => {
    // No reversal was ever posted — a crash between `revertMaturityClaim` and
    // `reopenMaturityEscrowOnFailure` leaves exactly this: FAILED, but still
    // funded. The retry will consume nothing, so headroom is irrelevant and
    // refusing here would strand a payment that is perfectly payable.
    expect((await reservation())!.consumedCents).toBe(3_000); // remaining 0

    const res = await PATCH(makeRequest(), params);

    expect(res.status).toBe(200);
    expect((await payment())!.status).toBe("PENDING");
  });

  it("leaves an escrowBacked:false row completely alone — no escrow read, no refusal", async () => {
    await fp.client.payCycleMaturityPayment.update({
      where: { id: PAYMENT_ID },
      data: { escrowBacked: false },
    });
    await reverseP1();
    await laterWave(7_000, 10_000); // the reservation is bone dry…

    const res = await PATCH(makeRequest(), params);

    // …and it does not matter: this row was never funded from escrow.
    expect(res.status).toBe(200);
    expect((await payment())!.status).toBe("PENDING");
  });

  it("still enforces the OWED ceiling first — an over-commit 409 is unchanged", async () => {
    // Regression fence: the escrow read is ADDITIVE. With owed collapsed to 0
    // the pre-existing guard must still fire, with its own message and shape.
    mockOwedCents.mockResolvedValue(0);
    await reverseP1(); // escrow headroom is fine — 3000 sitting there

    const res = await PATCH(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBeUndefined();
    expect(body).toMatchObject({ owedCents: 0, liveTotalCents: 3_000 });
    expect((await payment())!.status).toBe("FAILED");
  });
});
