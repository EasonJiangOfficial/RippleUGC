/**
 * ESCROW-BACKED Wise retry — FUND-BEFORE-SEND, end to end against the REAL
 * escrow primitives (F1).
 *
 * route.test.ts pins this route's branching with `lib/escrow/maturity-dispatch`
 * MOCKED, so it can prove which helper the route calls but never whether the
 * helper could actually succeed. This file wires the REAL
 * `maturity-dispatch` + `maturity-reservation` + the REAL route against ONE
 * stateful in-memory escrow store, so the reservation's arithmetic genuinely
 * decides the outcome.
 *
 * The blocker it exists to keep closed: rolling settlement let a LATER wave
 * consume the reservation cents that a FAILED payment's reversal had re-opened
 * (`lib/escrow/cycle-close.ts` — `evaluateMaturityWaveGate` tops up only the
 * shortfall against `remaining`, and reversal-re-opened cents are
 * indistinguishable from free headroom). The retry of that FAILED payment then
 * SENT the Wise transfer first and only afterwards tried to consume — so the
 * consume threw `MaturityReservationNotOpenError` AFTER the money had left
 * Ripple's Wise balance, leaving a SENT row with a real providerPayoutId, no
 * MATURITY_PAYOUT ledger entry, and an escrow account that was never debited.
 *
 * The interleaving reproduced below is exactly that one:
 *   T1  wave 1 owes $30  → reservation 3000, consumed 3000, P1 escrowBacked
 *   T2  P1 dispatch definitively rejected → reversal re-opens 3000 (OPEN)
 *   T3  wave 2 owes $100 → grows to 10000 and consumes ALL of it (CONSUMED,
 *       remaining 0). P1's funding is now wave 2's.
 *   T5  owner re-arms P1 → PENDING
 *   T6  owner retries the escrow Wise lane → MUST NOT SEND.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakePrisma } from "@/lib/escrow/__tests__/fake-prisma";

const ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const SETTLEMENT_ID = "settle-1";
const PAYMENT_ID = "mp-p1";

// ── The prisma the ROUTE sees: the escrow fake, plus the two delegates the
// route needs that the escrow fake does not model (a payout-info row, and the
// `creator` relation on the payment lookup). Everything money-shaped stays on
// the real fake so the reservation arithmetic is genuine.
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

type Anon<T> = (...a: unknown[]) => Promise<T>;
type TreasuryCheck = { ok: true } | { ok: false; reason: string };

const mockRequireBrandSession = vi.hoisted(() =>
  vi.fn(async () => ({ brandId: BRAND_ID, teamRole: "OWNER" as const, error: null })),
);
const mockSendWise = vi.hoisted(() => vi.fn());
const mockCheckPlatformWiseBalance = vi.hoisted(() =>
  vi.fn<Anon<TreasuryCheck>>(async () => ({ ok: true })),
);
const mockRecordAlert = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockCreateNotification = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));

vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: () => mockRequireBrandSession() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/community", () => ({ blockIfCommunityOrg: async () => null }));
vi.mock("@/lib/encrypt", () => ({
  decrypt: vi.fn(() => JSON.stringify({ wiseEmail: "jane@example.com" })),
  encrypt: vi.fn((v: string) => v),
}));
vi.mock("@/lib/notification-service", () => ({ createNotification: mockCreateNotification }));
// ⚠️ EVERY export, not just the one this suite asserts on — see the note in
// app/api/transcribe/__tests__/cross-table-cache.test.ts. `checkEscrowKillSwitch`
// fires `resolveAlertClass` on this path; an omitted export throws there.
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
    resolveAlert: vi.fn(async () => 0),
    resolveAlertClass: vi.fn(async () => 0),
  }),
);
vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayout: vi.fn(),
  sendWisePayoutWithCredentials: (...a: unknown[]) => mockSendWise(...a),
  getWiseAvailableBalance: vi.fn(async () => ({ ok: true, availableUsd: 1_000_000 })),
}));
vi.mock("@/lib/payout/wise-spend-reservation", () => ({
  acquireManualSpendReservation: vi.fn(),
  commitReservation: vi.fn(),
  releaseReservation: vi.fn(),
}));
vi.mock("@/lib/site-settings", () => ({ getWiseAllSendsEnabled: async () => true }));
vi.mock("@/lib/payout/launch-gate", () => ({
  assertPayoutLaunchAllowed: async () => undefined,
  PayoutLaunchBlockedError: class extends Error {},
}));
vi.mock("@/lib/escrow/treasury", () => ({
  checkPlatformWiseBalance: (...a: unknown[]) => mockCheckPlatformWiseBalance(...a),
}));
vi.mock("@/lib/escrow/disburse-lock", () => ({
  withTreasuryCheckLock: async (_rail: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: () => ({
    configured: true,
    value: { apiToken: "tok", profileId: "prof" },
  }),
}));

// REAL route + REAL escrow primitives under the fake store above.
import { POST } from "@/app/api/brand/maturity-payments/[id]/payout/wise/route";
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
  return new NextRequest(
    `http://localhost/api/brand/maturity-payments/${PAYMENT_ID}/payout/wise`,
    { method: "POST" },
  );
}
const params = { params: Promise.resolve({ id: PAYMENT_ID }) };

async function reservation() {
  return fp.client.escrowMaturityReservation.findUnique({
    where: { settlementId: SETTLEMENT_ID },
  });
}
async function account() {
  return fp.client.escrowAccount.findUnique({ where: { id: escrowAccountId } });
}
async function payment() {
  return fp.client.payCycleMaturityPayment.findUnique({ where: { id: PAYMENT_ID } });
}
/** Every ledger entry booked against THIS payment (either direction). */
async function paymentLegs() {
  return fp.client.escrowLedgerEntry.findMany({
    where: { refType: "PayCycleMaturityPayment", refId: PAYMENT_ID },
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
  fp = createFakePrisma();
  // Wise itself is HEALTHY by default in every case below: the provider would
  // happily move the money. Whether it is ASKED to is the whole point.
  mockSendWise.mockResolvedValue({ ok: true, transferId: 5555, quoteId: "q", recipientId: 7 });

  // The route's two extra delegates, layered over the escrow fake. `$transaction`
  // is inherited from the fake and still hands the escrow primitives the raw
  // fake client, so all money math stays on the real store.
  fake.current = {
    ...fp.client,
    payCycleMaturityPayment: {
      ...fp.client.payCycleMaturityPayment,
      async findFirst(args: { where: { id?: string; brandId?: string } }) {
        const row = await fp.client.payCycleMaturityPayment.findFirst(args);
        if (!row) return null;
        return {
          ...row,
          creator: { id: row.creatorId, name: "Jane Creator", email: "jane@example.com" },
        };
      },
    },
    creatorPayoutInfo: {
      findUnique: async () => ({
        creatorId: CREATOR_ID,
        brandId: BRAND_ID,
        method: "WISE",
        details: "enc",
      }),
    },
  };

  // ── T1: wave 1 settles $30 for creator A ────────────────────────────────
  const acct = await fp.client.escrowAccount.create({ data: { brandId: BRAND_ID } });
  escrowAccountId = acct.id;
  await postLedgerEntry({
    escrowAccountId,
    type: "DEPOSIT",
    amountCents: 100_000,
    idempotencyKey: `seed:${escrowAccountId}`,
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
      amount: 30, // $30.00 → 3000c
      currency: "USD",
      method: "WISE",
      status: "PENDING",
      escrowBacked: true,
    },
  });

  // ── T2: P1's dispatch is definitively rejected → reversal re-opens 3000 ──
  await fp.client.payCycleMaturityPayment.updateMany({
    where: { id: PAYMENT_ID },
    data: { status: "FAILED", failureReason: "Wise rejected" },
  });
  await reopenMaturityEscrowOnFailure({
    maturityPaymentId: PAYMENT_ID,
    escrowAccountId,
    settlementId: SETTLEMENT_ID,
    amountCents: 3_000,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** T3: a later wave grows the shared reservation and consumes `consumeCents`
 *  of it under its own wave-scoped key — the step that can eat P1's funding. */
async function laterWave(growByCents: number, consumeCents: number) {
  await growEscrowMaturityReservationInTx(fp.tx, {
    escrowAccountId,
    settlementId: SETTLEMENT_ID,
    additionalCents: growByCents,
  });
  await postMaturityPayoutLedgerEntryInTx(fp.tx, {
    escrowAccountId,
    settlementId: SETTLEMENT_ID,
    amountCents: consumeCents,
    idempotencyKey: `maturity-settle:${SETTLEMENT_ID}:2`,
    refType: "PayCycleMaturitySettlement",
    refId: SETTLEMENT_ID,
  });
}

/** T5: the owner re-arms the FAILED row (the PATCH guard is pinned separately;
 *  here we only need the row payable so the dispatch lane runs). */
async function rearm() {
  await fp.client.payCycleMaturityPayment.updateMany({
    where: { id: PAYMENT_ID },
    data: { status: "PENDING", failureReason: null },
  });
}

describe("escrow-backed Wise retry funds BEFORE it sends", () => {
  it("T1–T6: a later wave ate the re-opened cents → the retry sends NOTHING and stays un-SENT", async () => {
    // T3: wave 2 owes $100. remaining is P1's re-opened 3000, so it tops up
    // only 7000 → reservation 10000 → then consumes all 10000. P1's funding is
    // now wave 2's; remaining is 0 and the row is CONSUMED.
    await laterWave(7_000, 10_000);
    const before = await reservation();
    expect(before!.amountCents).toBe(10_000);
    expect(before!.consumedCents).toBe(10_000);
    expect(before!.status).toBe("CONSUMED");
    const acctBefore = await account();

    await rearm();

    // T6: the retry. Ripple's OWN treasury is fine — the only thing standing
    // between this request and a real transfer is the brand's reservation.
    const res = await POST(makeRequest(), params);
    const body = await res.json();

    // THE money assertion: not one cent may leave.
    expect(mockSendWise).not.toHaveBeenCalled();
    expect(res.status).toBe(409);
    expect(body.reason).toBe("ESCROW_UNFUNDED");
    expect(String(body.error)).toMatch(/escrow/i);

    // The row is NOT left claimed as SENT, and carries no provider id.
    const row = await payment();
    expect(row!.status).toBe("FAILED");
    expect(row!.providerPayoutId).toBeNull();

    // The escrow books are byte-identical: no consume, no reversal, no drift.
    const after = await reservation();
    expect(after!.amountCents).toBe(before!.amountCents);
    expect(after!.consumedCents).toBe(before!.consumedCents);
    expect(after!.status).toBe(before!.status);
    const acctAfter = await account();
    expect(acctAfter!.availableCents).toBe(acctBefore!.availableCents);
    expect(acctAfter!.reservedCents).toBe(acctBefore!.reservedCents);
    expect(acctAfter!.lifetimePaidOutCents).toBe(acctBefore!.lifetimePaidOutCents);

    // Exactly the T2 reversal on this payment — no second leg of any kind.
    const legs = await paymentLegs();
    expect(legs.map((l) => l.type)).toEqual(["MATURITY_PAYOUT_REVERSAL"]);

    // The owner is told, loudly, that this is an escrow-funding hold.
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: PAYMENT_ID }),
    );
  });

  it("happy retry: the reservation still has headroom → CONSUME, then send, then 200", async () => {
    // No later wave ran, so P1's re-opened 3000 is untouched.
    expect((await reservation())!.status).toBe("OPEN");
    await rearm();

    // Ordering proof: capture whether the consume leg was already on the ledger
    // at the instant the provider call was made.
    let consumeLegAtSendTime: string | null = null;
    mockSendWise.mockImplementation(async () => {
      const legs = await paymentLegs();
      const consume = legs.find((l) => l.type === "MATURITY_PAYOUT");
      consumeLegAtSendTime = consume ? consume.idempotencyKey : null;
      return { ok: true, transferId: 5555, quoteId: "q", recipientId: 7 };
    });

    const res = await POST(makeRequest(), params);
    expect(res.status).toBe(200);
    expect(mockSendWise).toHaveBeenCalledTimes(1);

    // The escrow debit was on the books BEFORE the money moved.
    expect(consumeLegAtSendTime).toBe(`maturity-payout-retry:${PAYMENT_ID}:1`);

    // Books: this payment's 3000 is drawn again, reservation back to CONSUMED.
    const after = await reservation();
    expect(after!.amountCents).toBe(3_000);
    expect(after!.consumedCents).toBe(3_000);
    expect(after!.status).toBe("CONSUMED");
    expect((await account())!.reservedCents).toBe(0);

    const legs = await paymentLegs();
    expect(legs.map((l) => l.type)).toEqual(["MATURITY_PAYOUT_REVERSAL", "MATURITY_PAYOUT"]);
    expect(legs[1].amountCents).toBe(-3_000);

    const row = await payment();
    expect(row!.status).toBe("SENT");
    expect(row!.providerPayoutId).toBe("5555");
  });

  it("consume succeeds then the provider call THROWS → the consume is reversed and the row is not SENT", async () => {
    await rearm();
    const acctBefore = await account();
    const resvBefore = await reservation();

    mockSendWise.mockRejectedValue(new Error("socket hang up before any request was made"));

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(String(body.error)).toMatch(/socket hang up/);

    // The row is NOT left claimed as SENT.
    const row = await payment();
    expect(row!.status).toBe("FAILED");

    // The consume we made is reversed: the reservation is back to its exact
    // pre-attempt balance and OPEN, ready for another re-arm.
    const after = await reservation();
    expect(after!.amountCents).toBe(resvBefore!.amountCents);
    expect(after!.consumedCents).toBe(resvBefore!.consumedCents);
    expect(after!.status).toBe("OPEN");
    const acctAfter = await account();
    expect(acctAfter!.availableCents).toBe(acctBefore!.availableCents);
    expect(acctAfter!.reservedCents).toBe(acctBefore!.reservedCents);
    expect(acctAfter!.lifetimePaidOutCents).toBe(acctBefore!.lifetimePaidOutCents);

    // Attempt 2's consume and its matching reversal are a DISTINCT pair from
    // attempt 1's — neither silently no-ops on a colliding key.
    const legs = await paymentLegs();
    expect(legs.map((l) => l.idempotencyKey)).toEqual([
      `maturity-reversal:${PAYMENT_ID}:1`,
      `maturity-payout-retry:${PAYMENT_ID}:1`,
      `maturity-reversal:${PAYMENT_ID}:2`,
    ]);
  });

  it("a later wave that left PARTIAL headroom still refuses a retry it cannot fully fund", async () => {
    // Wave 2 owes $100 but only tops up 7000 and then consumes 8500, leaving
    // 1500 un-consumed — real headroom, but short of P1's 3000.
    await laterWave(7_000, 8_500);
    expect((await reservation())!.status).toBe("OPEN");
    await rearm();

    const res = await POST(makeRequest(), params);
    expect(res.status).toBe(409);
    expect(mockSendWise).not.toHaveBeenCalled();
    expect((await payment())!.status).toBe("FAILED");
    // No partial draw: an overdraw must leave the reservation untouched.
    const after = await reservation();
    expect(after!.consumedCents).toBe(8_500);
  });
});
