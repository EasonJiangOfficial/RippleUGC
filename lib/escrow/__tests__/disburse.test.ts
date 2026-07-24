/**
 * Escrow epic (U4) — disbursement router tests (adversarial-review target).
 *
 * Covers: legacy no-op (no reservation), per-rail HOLD-never-partial-pay on
 * a short/unconfigured/unverifiable physical balance, successful dispatch +
 * ledger consumption on all three rails, atomic claim (no double-send),
 * failure re-credit (money-never-left release) vs. leave-SENT-for-
 * reconciliation (ambiguous outcome), reservation-headroom pre-check, and
 * independent per-leg isolation within one mixed-rail cycle.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

// Deterministic stand-in: same details -> same "fingerprint", different
// details -> different one. Keeps the H13 drift-detection tests hermetic
// and independent of a real ENCRYPTION_KEY.
const mockRecipientFingerprint = vi.hoisted(() =>
  vi.fn((details: Record<string, unknown>) => JSON.stringify(details)),
);
vi.mock("@/lib/payout/recipient-fingerprint", () => ({
  recipientFingerprint: (...a: [Record<string, unknown>]) => mockRecipientFingerprint(...a),
}));

const mockComputeDestinationDigest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/cycle-close", () => ({
  computePayoutDestinationDigest: (...a: unknown[]) => mockComputeDestinationDigest(...a),
}));

const mockPayCycleEntryFindMany = vi.hoisted(() => vi.fn());

const mockReservationFindUnique = vi.hoisted(() => vi.fn());
const mockReservationFindUniqueOrThrow = vi.hoisted(() => vi.fn());
const mockPaymentFindMany = vi.hoisted(() => vi.fn());
const mockPaymentUpdateMany = vi.hoisted(() => vi.fn());
const mockPaymentFindUnique = vi.hoisted(() => vi.fn());
const mockPaymentUpdate = vi.hoisted(() => vi.fn());
const mockCreatorPayoutInfoFindMany = vi.hoisted(() => vi.fn());
const mockConnectedPayoutAccountFindMany = vi.hoisted(() => vi.fn());
const mockConnectedPayoutAccountFindUnique = vi.hoisted(() => vi.fn());
const mockPaymentTransactionUpsert = vi.hoisted(() => vi.fn());
const mockTransaction = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    escrowReservation: {
      findUnique: (...a: unknown[]) => mockReservationFindUnique(...a),
      findUniqueOrThrow: (...a: unknown[]) => mockReservationFindUniqueOrThrow(...a),
    },
    payment: {
      findMany: (...a: unknown[]) => mockPaymentFindMany(...a),
      updateMany: (...a: unknown[]) => mockPaymentUpdateMany(...a),
      findUnique: (...a: unknown[]) => mockPaymentFindUnique(...a),
      update: (...a: unknown[]) => mockPaymentUpdate(...a),
    },
    creatorPayoutInfo: { findMany: (...a: unknown[]) => mockCreatorPayoutInfoFindMany(...a) },
    connectedPayoutAccount: {
      findMany: (...a: unknown[]) => mockConnectedPayoutAccountFindMany(...a),
      findUnique: (...a: unknown[]) => mockConnectedPayoutAccountFindUnique(...a),
    },
    paymentTransaction: { upsert: (...a: unknown[]) => mockPaymentTransactionUpsert(...a) },
    payCycleEntry: { findMany: (...a: unknown[]) => mockPayCycleEntryFindMany(...a) },
    $transaction: (...a: unknown[]) => mockTransaction(...a),
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({ recordAlert: (...a: unknown[]) => mockRecordAlert(...a) }));

const mockPostLedgerEntry = vi.hoisted(() => vi.fn());
const mockPostLedgerEntryInTx = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/ledger", () => ({
  postLedgerEntry: (...a: unknown[]) => mockPostLedgerEntry(...a),
  postLedgerEntryInTx: (...a: unknown[]) => mockPostLedgerEntryInTx(...a),
}));

const mockRecordBrandDebt = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/debt", () => ({
  recordBrandDebt: (...a: unknown[]) => mockRecordBrandDebt(...a),
}));

vi.mock("@/lib/escrow/tx", () => ({
  ESCROW_TX_OPTIONS: { maxWait: 5_000, timeout: 10_000 },
}));

const mockReleaseReservation = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/reservation", () => ({
  releaseEscrowReservation: (...a: unknown[]) => mockReleaseReservation(...a),
}));

const mockSendWise = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayoutWithCredentials: (...a: unknown[]) => mockSendWise(...a),
}));

const mockSendPayPal = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayoutWithCredentials: (...a: unknown[]) => mockSendPayPal(...a),
}));

const mockGetPlatformWiseCreds = vi.hoisted(() => vi.fn());
const mockGetPlatformPayPalCreds = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: (...a: unknown[]) => mockGetPlatformWiseCreds(...a),
  getPlatformPayPalCredentials: (...a: unknown[]) => mockGetPlatformPayPalCreds(...a),
}));

const mockCheckStripe = vi.hoisted(() => vi.fn());
const mockCheckWise = vi.hoisted(() => vi.fn());
const mockCheckPayPal = vi.hoisted(() => vi.fn());
const mockCheckCoherence = vi.hoisted(() => vi.fn());
const mockCheckAccountEnvCoherence = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/treasury", () => ({
  checkPlatformStripeBalance: (...a: unknown[]) => mockCheckStripe(...a),
  checkPlatformWiseBalance: (...a: unknown[]) => mockCheckWise(...a),
  checkPlatformPayPalBalance: (...a: unknown[]) => mockCheckPayPal(...a),
  checkPlatformCredentialModeCoherence: (...a: unknown[]) => mockCheckCoherence(...a),
  checkEscrowAccountEnvironmentCoherence: (...a: unknown[]) => mockCheckAccountEnvCoherence(...a),
}));

const mockCreateTransfer = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe/connect", () => ({
  createTransfer: (...a: unknown[]) => mockCreateTransfer(...a),
  transferIdempotencyKey: (payCycleId: string, userId: string) => `payout:${payCycleId}:${userId}`,
}));
vi.mock("@/lib/stripe/connect-constants", () => ({ CONNECT_PAYMENT_PROVIDER: "STRIPE_CONNECT" }));
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  // Same formula as the real STRIPE_PAYOUT_FEE_BPS=25 / FIXED=25 constants.
  payoutFeeCents: (amountCents: number) => Math.round((amountCents * 25) / 10_000) + 25,
}));

import { disburseEscrowCycle } from "@/lib/escrow/disburse";

function reservation(overrides: Record<string, unknown> = {}) {
  return {
    id: "resv-1",
    escrowAccountId: "acct-1",
    brandId: "brand-1",
    payCycleId: "cycle-1",
    amountCents: 1_000_000,
    consumedCents: 0,
    releasedCents: 0,
    status: "OPEN",
    createdAt: new Date(),
    resolvedAt: null,
    account: { providerEnvironment: "LIVE" },
    payCycle: { escrowDestinationDigest: "digest-abc" },
    ...overrides,
  };
}

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    campaignId: "camp-1",
    amount: 100,
    status: "PENDING",
    creator: { id: "creator-1", name: "Creator One", email: "c1@example.com" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockReservationFindUnique.mockResolvedValue(reservation());
  mockReservationFindUniqueOrThrow.mockResolvedValue(reservation());
  mockPaymentFindMany.mockResolvedValue([]);
  mockPaymentUpdateMany.mockResolvedValue({ count: 1 });
  // H13: no prior fingerprint on file by default — the first dispatch
  // attempt freezes it and proceeds.
  mockPaymentFindUnique.mockResolvedValue({ recipientFingerprint: null });
  mockPaymentUpdate.mockResolvedValue({});
  mockCreatorPayoutInfoFindMany.mockResolvedValue([]);
  mockConnectedPayoutAccountFindMany.mockResolvedValue([]);
  mockConnectedPayoutAccountFindUnique.mockResolvedValue(null);
  mockPaymentTransactionUpsert.mockResolvedValue({});
  mockTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({}));
  mockRecordAlert.mockResolvedValue(undefined);
  mockPostLedgerEntry.mockResolvedValue({ entry: {}, account: {}, duplicate: false });
  mockPostLedgerEntryInTx.mockResolvedValue({ entry: {}, account: {}, duplicate: false });
  mockReleaseReservation.mockResolvedValue({ reservation: {}, account: {} });
  mockGetPlatformWiseCreds.mockReturnValue({ configured: true, value: { apiToken: "tok", profileId: 42 } });
  mockGetPlatformPayPalCreds.mockReturnValue({
    configured: true,
    value: { clientId: "cid", clientSecret: "sec", mode: "live" },
  });
  mockCheckCoherence.mockReturnValue({ coherent: true });
  mockCheckAccountEnvCoherence.mockReturnValue({ coherent: true });
  // Default: destination digest matches (the common case) — tests exercise
  // a mismatch explicitly where relevant.
  mockPayCycleEntryFindMany.mockResolvedValue([{ creatorId: "creator-1", totalPay: 100 }]);
  mockComputeDestinationDigest.mockResolvedValue("digest-abc");
  mockRecordBrandDebt.mockResolvedValue({ ledgerEntry: {}, debt: null, account: {} });
});

describe("disburseEscrowCycle — legacy / no-op safety", () => {
  it("is a no-op for a cycle with NO EscrowReservation (legacy/non-escrow brand)", async () => {
    mockReservationFindUnique.mockResolvedValue(null);
    const result = await disburseEscrowCycle("cycle-legacy");
    expect(result).toMatchObject({ skipped: true, skipReason: "NO_RESERVATION" });
    expect(mockPaymentFindMany).not.toHaveBeenCalled();
  });

  it("skips a reservation that is already CONSUMED", async () => {
    mockReservationFindUnique.mockResolvedValue(reservation({ status: "CONSUMED" }));
    const result = await disburseEscrowCycle("cycle-1");
    expect(result).toMatchObject({ skipped: true, skipReason: "RESERVATION_NOT_OPEN" });
  });

  it("skips a reservation that is already RELEASED", async () => {
    mockReservationFindUnique.mockResolvedValue(reservation({ status: "RELEASED" }));
    const result = await disburseEscrowCycle("cycle-1");
    expect(result).toMatchObject({ skipped: true, skipReason: "RESERVATION_NOT_OPEN" });
  });

  it("skips when there are no positive-pay PENDING/APPROVED candidates", async () => {
    mockPaymentFindMany.mockResolvedValue([]);
    const result = await disburseEscrowCycle("cycle-1");
    expect(result).toMatchObject({ skipped: true, skipReason: "NO_CANDIDATES" });
  });

  it("H11 (round 2): refuses the WHOLE cycle when the EscrowAccount's stamped environment disagrees with the app's PAYMENT_MODE", async () => {
    mockReservationFindUnique.mockResolvedValue(
      reservation({ account: { providerEnvironment: "SANDBOX" } }),
    );
    mockCheckAccountEnvCoherence.mockReturnValue({
      coherent: false,
      appMode: "live",
      accountEnvironment: "SANDBOX",
    });
    const result = await disburseEscrowCycle("cycle-1");
    expect(result).toMatchObject({ skipped: true, skipReason: "ACCOUNT_ENVIRONMENT_MISMATCH" });
    expect(mockPaymentFindMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });

  it("never guards a self-payment (creatorId === brandId) into any leg", async () => {
    mockPaymentFindMany.mockResolvedValue([
      payment({ id: "pay-self", creatorId: "brand-1", creator: { id: "brand-1", name: "B", email: "b@x.com" } }),
    ]);
    const result = await disburseEscrowCycle("cycle-1");
    expect(result).toMatchObject({ skipped: true, skipReason: "NO_CANDIDATES" });
  });
});

describe("disburseEscrowCycle — Connect leg", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-c1", amount: 100 })]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({ stripeAccountId: "acct_123", status: "READY" });
  });

  it("HOLDS the whole leg + CRITICAL alert with the exact shortfall when Ripple's Stripe balance is SHORT — no partial pay", async () => {
    mockCheckStripe.mockResolvedValue({ ok: false, reason: "SHORT", availableCents: 5_000 });
    const result = await disburseEscrowCycle("cycle-1");
    expect(result.legs[0].held).toMatchObject({ reason: "SHORT", shortfallCents: 5_000 });
    expect(result.legs[0].paidCount).toBe(0);
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled(); // never even claimed
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_TREASURY_SHORT" }),
    );
  });

  it("pays via createTransfer and posts PAYOUT + PAYOUT_FEE consuming the reservation", async () => {
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_123" });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ rail: "CONNECT", paidCount: 1, paidCents: 10_000 });
    expect(mockCreateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 10_000, destinationAccountId: "acct_123" }),
    );
    expect(mockPostLedgerEntryInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: "PAYOUT", amountCents: -10_000, reservationId: "resv-1" }),
    );
    expect(mockPostLedgerEntryInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: "PAYOUT_FEE", reservationId: "resv-1" }),
    );
  });

  it("reverts the claim on a createTransfer failure and leaves the reservation UNTOUCHED (money never left; retryable)", async () => {
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockRejectedValue(new Error("Stripe unreachable"));

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ failedCount: 1, paidCount: 0 });
    // Binding rule: a release is TERMINAL — never released per-creator on a
    // merely-retryable send failure. The reservation stays OPEN so a future
    // tick can retry this exact creator against the SAME reservation.
    expect(mockReleaseReservation).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-c1", status: "SENT" },
      data: { status: "FAILED", failureReason: "Stripe unreachable" },
    });
    expect(mockPostLedgerEntryInTx).not.toHaveBeenCalled();
  });

  it("HOLDS the leg (no send) when the reservation lacks headroom for gross+fee", async () => {
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    // remaining = 10,000c; leg needs 10,000 (gross) + ~50 (fee) = 10,050c.
    mockReservationFindUniqueOrThrow.mockResolvedValue(
      reservation({ amountCents: 10_000, consumedCents: 0, releasedCents: 0 }),
    );
    const result = await disburseEscrowCycle("cycle-1");
    expect(result.legs[0].held?.reason).toBe("RESERVATION_HEADROOM");
    expect(mockCreateTransfer).not.toHaveBeenCalled();
  });

  it("skips a candidate already claimed by a concurrent tick (updateMany matched 0 rows) — never double-sends", async () => {
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockPaymentUpdateMany.mockResolvedValue({ count: 0 });
    const result = await disburseEscrowCycle("cycle-1");
    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(result.legs[0]).toMatchObject({ paidCount: 0, failedCount: 0 });
  });

  it("fails a creator whose Connect account is no longer READY without releasing their reservation slice", async () => {
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({ stripeAccountId: "acct_123", status: "RESTRICTED" });
    const result = await disburseEscrowCycle("cycle-1");
    expect(result.legs[0]).toMatchObject({ failedCount: 1, paidCount: 0 });
    expect(mockReleaseReservation).not.toHaveBeenCalled();
    expect(mockCreateTransfer).not.toHaveBeenCalled();
  });
});

describe("disburseEscrowCycle — Wise leg (repointed to Ripple's platform credentials)", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-w1", amount: 50 })]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-1", method: "WISE", details: JSON.stringify({ wiseEmail: "creator@example.com" }) },
    ]);
  });

  it("HOLDS the leg + ERROR alert when Ripple's platform Wise credentials are NOT configured — never a crash", async () => {
    mockCheckWise.mockResolvedValue({ ok: false, reason: "NOT_CONFIGURED", availableCents: null });
    const result = await disburseEscrowCycle("cycle-1");
    expect(result.legs[0].held).toMatchObject({ reason: "NOT_CONFIGURED" });
    expect(mockSendWise).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "ESCROW_PAYOUT_HELD" }),
    );
  });

  it("pays via sendWisePayoutWithCredentials using PLATFORM credentials, never a brand's", async () => {
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockSendWise.mockResolvedValue({ ok: true, transferId: 999, fundingOutcome: "COMPLETED" });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ rail: "WISE", paidCount: 1, paidCents: 5_000 });
    expect(mockSendWise).toHaveBeenCalledWith(
      { token: "tok", profileId: 42, live: true },
      expect.objectContaining({ recipientEmail: "creator@example.com", amount: 50 }),
    );
    expect(mockPostLedgerEntryInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: "PAYOUT", amountCents: -5_000 }),
    );
  });

  it("leaves the row SENT (no release) on an AMBIGUOUS funding outcome — never guesses", async () => {
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockSendWise.mockResolvedValue({ ok: false, fundingOutcome: "AMBIGUOUS", transferId: 555, error: "timeout" });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ failedCount: 1, paidCount: 0 });
    expect(mockReleaseReservation).not.toHaveBeenCalled();
    // Only the initial claim call — no revert-updateMany call.
    expect(mockPaymentUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("reverts the claim on a definitive REJECTED outcome without releasing (money never left; retryable)", async () => {
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockSendWise.mockResolvedValue({ ok: false, fundingOutcome: "REJECTED", error: "insufficient_funds" });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ failedCount: 1, paidCount: 0 });
    expect(mockReleaseReservation).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-w1", status: "SENT" },
      data: { status: "FAILED", failureReason: "insufficient_funds" },
    });
  });

  it("H13: freezes the recipient fingerprint on the FIRST dispatch attempt and still pays", async () => {
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockPaymentFindUnique.mockResolvedValue({ recipientFingerprint: null });
    mockSendWise.mockResolvedValue({ ok: true, transferId: 999, fundingOutcome: "COMPLETED" });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ paidCount: 1 });
    expect(mockPaymentUpdate).toHaveBeenCalledWith({
      where: { id: "pay-w1" },
      data: { recipientFingerprint: expect.any(String) },
    });
    expect(mockSendWise).toHaveBeenCalled();
  });

  it("H13: REFUSES to send when the destination fingerprint doesn't match what was frozen on an earlier attempt — never pays a drifted destination", async () => {
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    // A DIFFERENT frozen fingerprint than what the current CreatorPayoutInfo
    // would produce (the stand-in mock fingerprints as JSON.stringify of the
    // details object) — simulates the creator's Wise email having changed
    // since the first commit.
    mockPaymentFindUnique.mockResolvedValue({ recipientFingerprint: "some-other-frozen-fingerprint" });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ failedCount: 1, paidCount: 0 });
    expect(mockSendWise).not.toHaveBeenCalled();
    expect(mockPaymentUpdate).not.toHaveBeenCalled(); // never re-freezes over a mismatch
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-w1", status: "SENT" },
      data: { status: "FAILED", failureReason: expect.stringContaining("destination changed") },
    });
    expect(mockReleaseReservation).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });

  it("H13: PAYS when the current destination matches the already-frozen fingerprint (a legitimate retry)", async () => {
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    const frozen = JSON.stringify({ method: "WISE", wiseEmail: "creator@example.com" });
    mockPaymentFindUnique.mockResolvedValue({ recipientFingerprint: frozen });
    mockSendWise.mockResolvedValue({ ok: true, transferId: 999, fundingOutcome: "COMPLETED" });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ paidCount: 1 });
    expect(mockPaymentUpdate).not.toHaveBeenCalled(); // already frozen; no re-write
  });
});

describe("disburseEscrowCycle — never a standalone reservation consumer", () => {
  it("only ever touches reservedCents via postLedgerEntry's PAYOUT/PAYOUT_FEE branch — never releaseEscrowReservation", async () => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-c1", amount: 100 })]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({ stripeAccountId: "acct_123", status: "READY" });
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_123" });

    await disburseEscrowCycle("cycle-1");

    expect(mockReleaseReservation).not.toHaveBeenCalled();
    expect(mockPostLedgerEntryInTx).toHaveBeenCalled();
  });

  it("round 2 (M4): never passes brandId in any postLedgerEntry(InTx) input — it is server-derived by U1", async () => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-c1", amount: 100 })]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({ stripeAccountId: "acct_123", status: "READY" });
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_123" });

    await disburseEscrowCycle("cycle-1");

    for (const call of mockPostLedgerEntryInTx.mock.calls) {
      expect(call[1]).not.toHaveProperty("brandId");
    }
  });

  it("round 2 (H4): falls back to recordBrandDebt when the PAYOUT ledger entry can't post even alone after money left the provider", async () => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-c1", amount: 100 })]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({ stripeAccountId: "acct_123", status: "READY" });
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_123" });
    mockPostLedgerEntryInTx.mockRejectedValue(new Error("reservation overdrawn"));
    mockPostLedgerEntry.mockRejectedValue(new Error("still overdrawn"));

    await disburseEscrowCycle("cycle-1");

    expect(mockRecordBrandDebt).toHaveBeenCalledWith(
      expect.objectContaining({
        escrowAccountId: "acct-1",
        refType: "PAYOUT_TRANSFER",
        refId: "pay-c1",
      }),
    );
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });
});

describe("disburseEscrowCycle — PayPal leg (repointed to Ripple's platform credentials)", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-p1", amount: 25 })]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-1", method: "PAYPAL", details: JSON.stringify({ paypalEmail: "creator@example.com" }) },
    ]);
  });

  it("HOLDS the leg — PayPal balance is documented UNVERIFIABLE in v1, fails closed rather than guessing", async () => {
    mockCheckPayPal.mockResolvedValue({ ok: false, reason: "UNVERIFIABLE", availableCents: null });
    const result = await disburseEscrowCycle("cycle-1");
    expect(result.legs[0].held).toMatchObject({ reason: "UNVERIFIABLE" });
    expect(mockSendPayPal).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "ESCROW_PAYOUT_HELD" }),
    );
  });

  it("H11/M16: HOLDS the leg on an incoherent live/sandbox platform config BEFORE checking balance", async () => {
    mockCheckCoherence.mockReturnValue({
      coherent: false,
      rail: "PAYPAL",
      appMode: "live",
      platformMode: "sandbox",
    });
    const result = await disburseEscrowCycle("cycle-1");
    expect(result.legs[0].held).toMatchObject({ reason: "NOT_CONFIGURED" });
    expect(mockCheckPayPal).not.toHaveBeenCalled();
    expect(mockSendPayPal).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });
});

describe("disburseEscrowCycle — mixed-rail cycle: independent per-leg isolation", () => {
  it("HOLDS the Wise leg on a short balance while the Connect leg still pays — one leg's hold never blocks another", async () => {
    mockPaymentFindMany.mockResolvedValue([
      payment({ id: "pay-c1", creatorId: "creator-1", amount: 100 }),
      payment({
        id: "pay-w1",
        creatorId: "creator-2",
        amount: 50,
        creator: { id: "creator-2", name: "Creator Two", email: "c2@example.com" },
      }),
    ]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({ stripeAccountId: "acct_123", status: "READY" });
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-2", method: "WISE", details: JSON.stringify({ wiseEmail: "c2@example.com" }) },
    ]);
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_1" });
    mockCheckWise.mockResolvedValue({ ok: false, reason: "SHORT", availableCents: 100 });

    const result = await disburseEscrowCycle("cycle-1");
    const connectLeg = result.legs.find((l) => l.rail === "CONNECT")!;
    const wiseLeg = result.legs.find((l) => l.rail === "WISE")!;

    expect(connectLeg).toMatchObject({ paidCount: 1, held: null });
    expect(wiseLeg).toMatchObject({ paidCount: 0, held: expect.objectContaining({ reason: "SHORT" }) });
  });
});
