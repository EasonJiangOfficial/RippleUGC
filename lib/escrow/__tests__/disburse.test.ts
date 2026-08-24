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
// C9 — the Connect-lane resolver moved OUT of this module and into
// cycle-close.ts, so BOTH sides of the digest freeze/verify pair call one
// function. Its own behaviour is covered in cycle-close.test.ts; here it is
// stubbed alongside the digest, exactly as it was when it was private.
const mockResolveConnectLane = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => new Set<string>()),
);
vi.mock("@/lib/escrow/cycle-close", () => ({
  computePayoutDestinationDigest: (...a: unknown[]) => mockComputeDestinationDigest(...a),
  resolveConnectLaneCreatorIds: (...a: unknown[]) => mockResolveConnectLane(...a),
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
const mockLedgerEntryFindUnique = vi.hoisted(() => vi.fn());
const mockKillSwitchFindUnique = vi.hoisted(() => vi.fn());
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
    escrowLedgerEntry: { findUnique: (...a: unknown[]) => mockLedgerEntryFindUnique(...a) },
    payCycleEntry: { findMany: (...a: unknown[]) => mockPayCycleEntryFindMany(...a) },
    // The kill switch is NOT stubbed out — the REAL lib/escrow/kill-switch.ts
    // runs in every test here, and only the single store read it depends on is
    // mocked (same convention as the launch gate above). Flipping this flips
    // real policy, not a test double's opinion.
    escrowKillSwitch: { findUnique: (...a: unknown[]) => mockKillSwitchFindUnique(...a) },
    $transaction: (...a: unknown[]) => mockTransaction(...a),
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
    resolveAlert: vi.fn().mockResolvedValue(0),
    resolveAlertClass: vi.fn().mockResolvedValue(0),
  }),
);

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

// The payout launch gate is NOT stubbed out. The REAL policy
// (lib/payout/launch-gate.ts) runs in every test in this file; the only thing
// mocked is the SiteSettings read it depends on, so the gate tests exercise the
// actual rule rather than a hand-written restatement of it — and flipping the
// allowlist below flips real policy, not a test double's opinion.
const mockGetPayoutLaunchAllowlist = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site-settings", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/site-settings")>("@/lib/site-settings");
  return {
    ...actual,
    getPayoutLaunchAllowlist: (...a: unknown[]) => mockGetPayoutLaunchAllowlist(...a),
  };
});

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
import { __resetEscrowKillSwitchStateForTests } from "@/lib/escrow/kill-switch";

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
  // Default: no PAYOUT has ever been ledgered for the candidate — the normal
  // first-dispatch case, so the double-send guard is a no-op.
  mockLedgerEntryFindUnique.mockResolvedValue(null);
  // The tx handle must expose the models used INSIDE a transaction — the Wise
  // pre-fund persist writes Payment + PaymentTransaction together.
  mockTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({
      payment: { update: (...a: unknown[]) => mockPaymentUpdate(...a) },
      paymentTransaction: { upsert: (...a: unknown[]) => mockPaymentTransactionUpsert(...a) },
    }),
  );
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
  // Default = production's actual configuration: an EMPTY launch allowlist,
  // which the real gate treats as "every brand allowed on every rail".
  mockGetPayoutLaunchAllowlist.mockResolvedValue([]);
  // Default: no kill-switch row at all — production's normal state, in which
  // the switch is DISENGAGED and every rail pays as before.
  mockKillSwitchFindUnique.mockResolvedValue(null);
  __resetEscrowKillSwitchStateForTests();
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
      expect.objectContaining({ onTransferCreated: expect.any(Function) }),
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

/**
 * Gap 2, first half — this was the ONLY Wise send in the repo that passed no
 * `onTransferCreated` hook, so a kill in the ~40s create->fund window left a
 * SENT row with no provider id anywhere and lib/escrow/wise-reconcile.ts had
 * nothing to poll.
 */
describe("disburseEscrowCycle — Wise leg persists the transferId BEFORE funding", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-w1", amount: 50 })]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      {
        creatorId: "creator-1",
        method: "WISE",
        details: JSON.stringify({ wiseEmail: "creator@example.com" }),
      },
    ]);
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
  });

  /** Drives the REAL hook the router passed, exactly as the Wise client does. */
  async function driveHook(transferId: number, env: "SANDBOX" | "LIVE" = "LIVE"): Promise<void> {
    const opts = mockSendWise.mock.calls[0]![2] as {
      onTransferCreated?: (id: number, e: string) => Promise<void>;
    };
    await opts.onTransferCreated!(transferId, env);
  }

  it("passes an onTransferCreated hook that writes the id to BOTH the Payment and its PaymentTransaction", async () => {
    mockSendWise.mockImplementation(
      async (
        _creds: unknown,
        _input: unknown,
        opts: { onTransferCreated?: (id: number, e: string) => Promise<void> },
      ) => {
        // Real client order: create -> persist -> fund.
        await opts.onTransferCreated!(4242, "LIVE");
        return { ok: true, transferId: 4242, fundingOutcome: "COMPLETED" };
      },
    );

    await disburseEscrowCycle("cycle-1");

    expect(mockPaymentUpdate).toHaveBeenCalledWith({
      where: { id: "pay-w1" },
      data: { providerPayoutId: "4242", providerEnvironment: "LIVE" },
    });
    expect(mockPaymentTransactionUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { paymentId: "pay-w1" },
        create: expect.objectContaining({
          provider: "WISE",
          providerPayoutId: "4242",
          providerEnvironment: "LIVE",
        }),
        update: expect.objectContaining({ providerPayoutId: "4242" }),
      }),
    );
  });

  it("persists BEFORE the ledger debit — the id is durable even if funding never resolves", async () => {
    const order: string[] = [];
    // payment.update is ALSO used to freeze the recipient fingerprint, so match
    // on the payload rather than the call count.
    mockPaymentUpdate.mockImplementation(async (args: { data?: Record<string, unknown> }) => {
      if (args?.data && "providerPayoutId" in args.data) order.push("persist");
      return {};
    });
    mockPostLedgerEntryInTx.mockImplementation(async () => {
      order.push("ledger");
      return { entry: {}, account: {}, duplicate: false };
    });
    mockSendWise.mockImplementation(
      async (
        _c: unknown,
        _i: unknown,
        opts: { onTransferCreated?: (id: number, e: string) => Promise<void> },
      ) => {
        await opts.onTransferCreated!(4242, "LIVE");
        return { ok: true, transferId: 4242, fundingOutcome: "COMPLETED" };
      },
    );

    await disburseEscrowCycle("cycle-1");

    expect(order).toEqual(["persist", "ledger"]);
  });

  it("stamps the SANDBOX environment the client reports, never a hardcoded LIVE", async () => {
    mockSendWise.mockResolvedValue({ ok: true, transferId: 7, fundingOutcome: "COMPLETED" });
    await disburseEscrowCycle("cycle-1");
    await driveHook(7, "SANDBOX");

    expect(mockPaymentUpdate).toHaveBeenCalledWith({
      where: { id: "pay-w1" },
      data: { providerPayoutId: "7", providerEnvironment: "SANDBOX" },
    });
  });

  it("AMBIGUOUS outcome: persists the transferId the client handed back, so the reconciler has something to poll", async () => {
    mockSendWise.mockResolvedValue({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      transferId: 555,
      providerEnvironment: "LIVE",
      error: "timeout",
    });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ failedCount: 1, paidCount: 0 });
    expect(mockPaymentUpdate).toHaveBeenCalledWith({
      where: { id: "pay-w1" },
      data: { providerPayoutId: "555", providerEnvironment: "LIVE" },
    });
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ transferId: 555, transferIdPersisted: true }),
      }),
    );
    // Still no ledger entry — an unknown outcome is never ledgered.
    expect(mockPostLedgerEntryInTx).not.toHaveBeenCalled();
  });

  it("AMBIGUOUS with a FAILING persist: never throws, and the alert says the id could not be saved", async () => {
    mockSendWise.mockResolvedValue({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      transferId: 556,
      error: "timeout",
    });
    // Fail the write INSIDE the persist transaction (the fingerprint freeze
    // uses payment.update too, so failing that would change the path taken).
    mockPaymentTransactionUpsert.mockRejectedValue(new Error("db down"));

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ failedCount: 1 });
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("could NOT be persisted"),
        context: expect.objectContaining({ transferIdPersisted: false }),
      }),
    );
  });

  it("AMBIGUOUS with NO transferId at all: says so explicitly rather than implying the row is pollable", async () => {
    mockSendWise.mockResolvedValue({ ok: false, fundingOutcome: "AMBIGUOUS", error: "timeout" });

    await disburseEscrowCycle("cycle-1");

    expect(mockPaymentUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ providerPayoutId: expect.anything() }) }),
    );
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("NO Wise transferId was returned"),
        context: expect.objectContaining({ transferId: null, transferIdPersisted: false }),
      }),
    );
  });

  it("a definitive REJECTED persists nothing — money never left, so there is no transfer to reconcile", async () => {
    mockSendWise.mockResolvedValue({
      ok: false,
      fundingOutcome: "REJECTED",
      error: "insufficient_funds",
    });

    await disburseEscrowCycle("cycle-1");

    expect(mockPaymentTransactionUpsert).not.toHaveBeenCalled();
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
    // These cover the leg mechanics DOWNSTREAM of the launch gate (the
    // coherence-before-balance ordering and the fail-closed unverifiable-balance
    // hold). They run on the real gate with the default empty allowlist, which
    // now lets PayPal through. The gate itself is covered by the describe below.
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

/**
 * The PayPal re-credit bug.
 *
 * The leg used to revert the claim on ANY `ok:false`, on the premise that
 * "PayPal's payout create call is synchronous with no ambiguous state exposed by
 * this wrapper — any !ok means the batch was never accepted, so money never
 * left". A POST that times out may have been fully accepted, so the real failure
 * mode was: batch accepted -> read timed out -> retry timed out -> row FAILED,
 * NO PAYOUT ledger entry posted, reservation left OPEN. Those cents stayed
 * available/reservable — a re-credit of money that had already left — while the
 * creator read as unpaid despite having been paid.
 *
 * The ledger assertions are the load-bearing ones: no PAYOUT entry may be posted
 * (we cannot claim the money moved) AND no release/reopen may happen (we cannot
 * claim it didn't).
 */
describe("disburseEscrowCycle — PayPal leg never re-credits after an INDETERMINATE send", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-p1", amount: 25 })]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-1", method: "PAYPAL", details: JSON.stringify({ paypalEmail: "creator@example.com" }) },
    ]);
    mockGetPlatformPayPalCreds.mockReturnValue({
      configured: true,
      value: { clientId: "cid", clientSecret: "sec", mode: "live" },
    });
    mockCheckPayPal.mockResolvedValue({ ok: true, availableCents: 10_000_000 });
  });

  it("timeout-after-accept: row is NOT reverted, NOT FAILED, and NO ledger entry is posted", async () => {
    // Exactly the shape the client now returns when the POST timed out twice:
    // the batch may be live at PayPal and we cannot tell.
    mockSendPayPal.mockResolvedValue({
      ok: false,
      error: "PayPal request timed out",
      sendOutcome: "INDETERMINATE",
    });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ rail: "PAYPAL", paidCount: 0, failedCount: 1 });

    // NOT reverted: the ONLY payment.updateMany is the initial claim. A revert
    // would show up as a second call writing status FAILED.
    expect(mockPaymentUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockPaymentUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );

    // NO ledger entry: we must not claim the money moved...
    expect(mockPostLedgerEntryInTx).not.toHaveBeenCalled();
    // ...and the reservation is untouched, so we do not claim it didn't either.
    // This is the re-credit that used to happen.
    expect(mockReleaseReservation).not.toHaveBeenCalled();
  });

  it("timeout-after-accept: marks the PaymentTransaction FUNDING_INDETERMINATE so the brand sees PROCESSING, not Paid and not Failed", async () => {
    mockSendPayPal.mockResolvedValue({
      ok: false,
      error: "PayPal request timed out",
      sendOutcome: "INDETERMINATE",
    });

    await disburseEscrowCycle("cycle-1");

    expect(mockPaymentTransactionUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { paymentId: "pay-p1" },
        create: expect.objectContaining({ providerStatus: "FUNDING_INDETERMINATE" }),
        update: expect.objectContaining({ providerStatus: "FUNDING_INDETERMINATE" }),
      }),
    );
    // NEVER "CREATED" — that is the TERMINAL SUCCESS marker on this rail, and
    // writing it here would show a green "Paid" for unconfirmed money.
    expect(mockPaymentTransactionUpsert).not.toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ providerStatus: "CREATED" }),
      }),
    );
  });

  it("timeout-after-accept: raises a CRITICAL reconciliation alert naming the sender_batch_id", async () => {
    mockSendPayPal.mockResolvedValue({
      ok: false,
      error: "PayPal request timed out",
      sendOutcome: "INDETERMINATE",
    });

    await disburseEscrowCycle("cycle-1");

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        code: "PAYPAL_SEND_INDETERMINATE",
        entityId: "pay-p1",
        message: expect.stringContaining("ripple-pay-p1"),
        context: expect.objectContaining({ sendOutcome: "INDETERMINATE" }),
      }),
    );
  });

  it("DUPLICATE batch rejection is treated as evidence of SUCCESS — never FAILED", async () => {
    // PayPal refuses because sender_batch_id already exists, which proves the
    // first attempt was accepted and the money left.
    mockSendPayPal.mockResolvedValue({
      ok: false,
      error: "PayPal already has this payout batch",
      sendOutcome: "DUPLICATE",
    });

    await disburseEscrowCycle("cycle-1");

    expect(mockPaymentUpdateMany).toHaveBeenCalledTimes(1); // claim only
    expect(mockPaymentUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );
    expect(mockPaymentTransactionUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ providerStatus: "FUNDING_INDETERMINATE" }),
      }),
    );
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "PAYPAL_SEND_INDETERMINATE",
        message: expect.stringContaining("DUPLICATE"),
      }),
    );
    expect(mockReleaseReservation).not.toHaveBeenCalled();
  });

  it("REGRESSION — a genuine 4xx rejection still reverts to FAILED exactly as before", async () => {
    mockSendPayPal.mockResolvedValue({
      ok: false,
      error: "RECEIVER_UNREGISTERED",
      sendOutcome: "REJECTED",
    });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ paidCount: 0, failedCount: 1 });
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-p1", status: "SENT" },
      data: { status: "FAILED", failureReason: "RECEIVER_UNREGISTERED" },
    });
    // Still no release — money never left, but the reservation stays OPEN so a
    // later tick can retry this exact creator.
    expect(mockReleaseReservation).not.toHaveBeenCalled();
    expect(mockPostLedgerEntryInTx).not.toHaveBeenCalled();
  });

  it("REGRESSION — an UNCLASSIFIED ok:false (no sendOutcome) keeps the old revert behaviour", async () => {
    // Fail-open on `undefined`: any caller or test double predating the
    // classification must behave exactly as it did before.
    mockSendPayPal.mockResolvedValue({ ok: false, error: "Brand hasn't connected PayPal" });

    await disburseEscrowCycle("cycle-1");

    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-p1", status: "SENT" },
      data: { status: "FAILED", failureReason: "Brand hasn't connected PayPal" },
    });
  });

  it("REGRESSION — a successful send is completely unchanged: CREATED + a PAYOUT debit", async () => {
    mockSendPayPal.mockResolvedValue({
      ok: true,
      payoutBatchId: "batch-1",
      sendOutcome: "ACCEPTED",
    });

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ rail: "PAYPAL", paidCount: 1, paidCents: 2_500 });
    expect(mockPaymentTransactionUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          providerStatus: "CREATED",
          providerPayoutId: "batch-1",
        }),
      }),
    );
    expect(mockPostLedgerEntryInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: "PAYOUT", amountCents: -2_500 }),
    );
    expect(mockRecordAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({ code: "PAYPAL_SEND_INDETERMINATE" }),
    );
  });
});

describe("disburseEscrowCycle — payout launch gate is consulted at the point of dispatch", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-p1", amount: 25 })]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-1", method: "PAYPAL", details: JSON.stringify({ paypalEmail: "creator@example.com" }) },
    ]);
    // Platform PayPal credentials ARE configured and the physical-balance probe
    // SUCCEEDS, so every incidental reason the PayPal leg holds is removed and
    // the launch gate is the ONLY thing that can decide whether money moves.
    mockGetPlatformPayPalCreds.mockReturnValue({
      configured: true,
      value: { clientId: "cid", clientSecret: "sec", mode: "live" },
    });
    mockCheckPayPal.mockResolvedValue({ ok: true, availableCents: 10_000_000 });
    mockSendPayPal.mockResolvedValue({ ok: true, payoutBatchId: "batch-1" });
  });

  it("PROCESSES a PAYPAL-rail reservation and reaches the send — PayPal is no longer banned wholesale", async () => {
    // The empty allowlist (production's actual configuration) allows every
    // brand on every rail. Before the ban was lifted this same setup could not
    // pay a creator no matter how the platform was configured.
    const result = await disburseEscrowCycle("cycle-1");

    const paypalLeg = result.legs.find((l) => l.rail === "PAYPAL")!;
    expect(paypalLeg).toMatchObject({ paidCount: 1, held: null });
    expect(mockSendPayPal).toHaveBeenCalledTimes(1);
  });

  it("SKIPS cleanly when the gate genuinely refuses — a non-empty allowlist that excludes the brand", async () => {
    // This is the control that still exists: the optional canary allowlist. If
    // the router did not consult the gate, narrowing the allowlist mid-incident
    // would not stop the 4-minute tick from paying.
    mockGetPayoutLaunchAllowlist.mockResolvedValue(["some-other-brand"]);

    const result = await disburseEscrowCycle("cycle-1");

    const paypalLeg = result.legs.find((l) => l.rail === "PAYPAL")!;
    expect(paypalLeg).toMatchObject({
      paidCount: 0,
      paidCents: 0,
      failedCount: 0,
      held: expect.objectContaining({
        reason: "LAUNCH_BLOCKED",
        // The gate's OWN machine-readable code, carried through verbatim.
        gateReason: "NOT_ALLOWLISTED",
      }),
    });

    // No PayPal API call was attempted, and zero provider work of any kind: the
    // gate precedes the credential read, the coherence check and the balance probe.
    expect(mockSendPayPal).not.toHaveBeenCalled();
    expect(mockCheckPayPal).not.toHaveBeenCalled();
    expect(mockCheckCoherence).not.toHaveBeenCalled();
  });

  it("leaves the reservation untouched on a gate skip — no claim, no ledger entry, so a later tick pays once the gate re-opens", async () => {
    mockGetPayoutLaunchAllowlist.mockResolvedValue(["some-other-brand"]);

    await disburseEscrowCycle("cycle-1");

    // A claim would flip the Payment PENDING/APPROVED -> SENT.
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    // A PAYOUT/PAYOUT_FEE entry is the ONLY thing that consumes the reservation.
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPostLedgerEntryInTx).not.toHaveBeenCalled();
  });

  it("records WHY it skipped, entity-scoped to the cycle", async () => {
    mockGetPayoutLaunchAllowlist.mockResolvedValue(["some-other-brand"]);

    await disburseEscrowCycle("cycle-1");

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "escrow/disbursement",
        code: "ESCROW_PAYOUT_HELD",
        entityType: "payCycle",
        entityId: "cycle-1",
        message: expect.stringContaining("NOT_ALLOWLISTED"),
      }),
    );
  });

  it("RESOLVES rather than throwing — a blocked rail must not abort the tick's other reservations", async () => {
    // worker/escrow-disburse.ts wraps each cycle in its own try/catch, so a
    // throw here would be contained; but it would still cost this cycle a
    // WORKER_UNHANDLED_ERROR alert every 4 minutes forever. A clean skip is the
    // contract.
    mockGetPayoutLaunchAllowlist.mockResolvedValue(["some-other-brand"]);

    await expect(disburseEscrowCycle("cycle-1")).resolves.toMatchObject({
      skipped: false,
    });
  });

  it("HOLDS fail-closed when the gate cannot be EVALUATED — reported as gateError, never as a policy decision", async () => {
    // A gate we cannot evaluate must never authorize money movement, but it must
    // also not be dressed up as a refusal the gate never actually returned.
    mockGetPayoutLaunchAllowlist.mockRejectedValue(new Error("settings read failed"));

    const result = await disburseEscrowCycle("cycle-1");

    const paypalLeg = result.legs.find((l) => l.rail === "PAYPAL")!;
    expect(paypalLeg.held).toMatchObject({
      reason: "LAUNCH_BLOCKED",
      gateError: "settings read failed",
    });
    expect(paypalLeg.held).not.toHaveProperty("gateReason");
    expect(mockSendPayPal).not.toHaveBeenCalled();
  });

  it("still pays the allowed rail in a mixed cycle — a gate block is scoped to its own leg", async () => {
    mockGetPayoutLaunchAllowlist.mockResolvedValue(["some-other-brand"]);
    mockPaymentFindMany.mockResolvedValue([
      payment({ id: "pay-c1", creatorId: "creator-1", amount: 100 }),
      payment({
        id: "pay-p1",
        creatorId: "creator-2",
        amount: 25,
        creator: { id: "creator-2", name: "Creator Two", email: "c2@example.com" },
      }),
    ]);
    mockPayCycleEntryFindMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: 100 },
      { creatorId: "creator-2", totalPay: 25 },
    ]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({
      stripeAccountId: "acct_123",
      status: "READY",
    });
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      {
        creatorId: "creator-2",
        method: "PAYPAL",
        details: JSON.stringify({ paypalEmail: "c2@example.com" }),
      },
    ]);
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_1" });

    const result = await disburseEscrowCycle("cycle-1");

    const connectLeg = result.legs.find((l) => l.rail === "CONNECT")!;
    const paypalLeg = result.legs.find((l) => l.rail === "PAYPAL")!;

    // CONNECT is never launch-gated, so it pays even while PayPal is refused.
    expect(connectLeg).toMatchObject({ paidCount: 1, held: null });
    expect(paypalLeg).toMatchObject({
      paidCount: 0,
      held: expect.objectContaining({ reason: "LAUNCH_BLOCKED" }),
    });
    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);
    expect(mockSendPayPal).not.toHaveBeenCalled();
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

describe("disburseEscrowCycle — a reversed payout must never silently re-send", () => {
  /**
   * The trap this guards, reproduced end to end over TWO consecutive ticks:
   *
   *   tick 1  -> PayPal send #1, PAYOUT -2500 posted as `escrow-payout:pay-p1`
   *   webhook -> PAYMENT.PAYOUTS-ITEM.RETURNED posts PAYOUT_REVERSAL +2500 and
   *              settles the Payment (money is back in Ripple's balance)
   *   tick 2  -> the Payment is claimable again, so the router re-sends...
   *
   * ...and `postPayoutLedgerEntries` reuses the SAME deterministic key, so the
   * second, REAL send dedupes into `duplicate: true` and posts NOTHING. Net
   * ledger: $0. Net cash: $25 out of Ripple's PayPal. The brand's escrow is
   * credited back money Ripple actually spent.
   *
   * The ledger below is a real in-memory stand-in that dedupes on
   * idempotencyKey exactly as lib/escrow/ledger.ts does, so the assertions are
   * about the ROUTER's behaviour, not about a mock's opinion.
   */
  let ledger: Array<{ idempotencyKey: string; type: string; amountCents: number }>;

  /** Sum of every entry the ledger actually accepted — the honest net. */
  const netLedgerCents = () => ledger.reduce((sum, e) => sum + e.amountCents, 0);

  beforeEach(() => {
    ledger = [];

    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-p1", amount: 25 })]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-1", method: "PAYPAL", details: JSON.stringify({ paypalEmail: "creator@example.com" }) },
    ]);
    // The whole point: the platform PayPal balance read now SUCCEEDS, so the
    // leg dispatches instead of holding.
    mockCheckPayPal.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockSendPayPal.mockResolvedValue({ ok: true, payoutBatchId: "batch-1" });

    mockPostLedgerEntryInTx.mockImplementation(
      async (_tx: unknown, input: { idempotencyKey: string; type: string; amountCents: number }) => {
        const existing = ledger.find((e) => e.idempotencyKey === input.idempotencyKey);
        if (existing) return { entry: existing, account: {}, duplicate: true };
        const entry = {
          idempotencyKey: input.idempotencyKey,
          type: input.type,
          amountCents: input.amountCents,
        };
        ledger.push(entry);
        return { entry, account: {}, duplicate: false };
      },
    );
    mockLedgerEntryFindUnique.mockImplementation(
      async ({ where }: { where: { idempotencyKey: string } }) =>
        ledger.find((e) => e.idempotencyKey === where.idempotencyKey) ?? null,
    );
  });

  /** What lib/escrow/payout-reversal.ts posts when PayPal reports a return. */
  function postReversal() {
    const original = ledger.find((e) => e.idempotencyKey === "escrow-payout:pay-p1")!;
    ledger.push({
      idempotencyKey: `reversal:${original.idempotencyKey}`,
      type: "PAYOUT_REVERSAL",
      amountCents: Math.abs(original.amountCents),
    });
  }

  it("tick 1 pays once and debits the ledger once", async () => {
    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ rail: "PAYPAL", paidCount: 1, paidCents: 2_500 });
    expect(mockSendPayPal).toHaveBeenCalledTimes(1);
    expect(ledger).toEqual([
      { idempotencyKey: "escrow-payout:pay-p1", type: "PAYOUT", amountCents: -2_500 },
    ]);
    expect(netLedgerCents()).toBe(-2_500);
  });

  it("REFUSES the second send after a reversal reopened the Payment — the ledger can no longer go silent", async () => {
    await disburseEscrowCycle("cycle-1");
    expect(mockSendPayPal).toHaveBeenCalledTimes(1);

    // PayPal returns the money; the reversal credits the reservation back.
    postReversal();
    expect(netLedgerCents()).toBe(0);

    // Whatever reopened it — the reversal core, or a brand flipping FAILED ->
    // PENDING through app/api/brand/payments/[id]/route.ts — the row is
    // claimable again on the next tick.
    const result = await disburseEscrowCycle("cycle-1");

    // THE ASSERTION THAT MATTERS: no second send.
    expect(mockSendPayPal).toHaveBeenCalledTimes(1);
    expect(result.legs[0]).toMatchObject({ rail: "PAYPAL", paidCount: 0, failedCount: 1 });

    // And the ledger still tells the truth about the one send that happened
    // and the one reversal that returned it.
    expect(ledger.map((e) => e.type)).toEqual(["PAYOUT", "PAYOUT_REVERSAL"]);
    expect(netLedgerCents()).toBe(0);

    // Loud, not silent: FAILED with a CRITICAL alert for an operator.
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "pay-p1", status: "SENT" }),
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        code: "ESCROW_PAYOUT_HELD",
        entityId: "pay-p1",
        message: expect.stringContaining("REFUSED"),
      }),
    );
  });

  it("refuses a re-send even when the payout was NEVER reversed (plain duplicate dispatch)", async () => {
    await disburseEscrowCycle("cycle-1");
    const result = await disburseEscrowCycle("cycle-1");

    expect(mockSendPayPal).toHaveBeenCalledTimes(1);
    expect(result.legs[0]).toMatchObject({ paidCount: 0, failedCount: 1 });
    expect(netLedgerCents()).toBe(-2_500);
  });

  it("refuses on the WISE rail too — the guard is rail-agnostic", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-1", method: "WISE", details: JSON.stringify({ wiseEmail: "creator@example.com" }) },
    ]);
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockSendWise.mockResolvedValue({ ok: true, transferId: "wt-1", status: "outgoing_payment_sent" });

    await disburseEscrowCycle("cycle-1");
    expect(mockSendWise).toHaveBeenCalledTimes(1);

    const result = await disburseEscrowCycle("cycle-1");

    expect(mockSendWise).toHaveBeenCalledTimes(1);
    expect(result.legs[0]).toMatchObject({ rail: "WISE", paidCount: 0, failedCount: 1 });
  });

  it("refuses on the CONNECT rail too", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({
      stripeAccountId: "acct_123",
      status: "READY",
    });
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_1" });

    await disburseEscrowCycle("cycle-1");
    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);

    const result = await disburseEscrowCycle("cycle-1");

    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);
    expect(result.legs[0]).toMatchObject({ rail: "CONNECT", paidCount: 0, failedCount: 1 });
  });

  it("still pays a DIFFERENT creator in the same cycle — the guard is per-payment", async () => {
    await disburseEscrowCycle("cycle-1");

    mockPaymentFindMany.mockResolvedValue([
      payment({ id: "pay-p1", amount: 25 }),
      payment({
        id: "pay-p2",
        amount: 40,
        creatorId: "creator-2",
        creator: { id: "creator-2", name: "Creator Two", email: "c2@example.com" },
      }),
    ]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-1", method: "PAYPAL", details: JSON.stringify({ paypalEmail: "creator@example.com" }) },
      { creatorId: "creator-2", method: "PAYPAL", details: JSON.stringify({ paypalEmail: "c2@example.com" }) },
    ]);
    mockPayCycleEntryFindMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: 25 },
      { creatorId: "creator-2", totalPay: 40 },
    ]);

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ rail: "PAYPAL", paidCount: 1, failedCount: 1 });
    expect(ledger.some((e) => e.idempotencyKey === "escrow-payout:pay-p2")).toBe(true);
    expect(netLedgerCents()).toBe(-6_500);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EMERGENCY STOP — the kill switch, enforced at the POINT OF DISPATCH.
//
// The real lib/escrow/kill-switch.ts runs here; only its single store read is
// mocked. Each rail is proved INDEPENDENTLY, because a switch wired into two
// of three rails is not a kill switch — and the resumability case proves a
// refusal leaves nothing to clean up.
// ─────────────────────────────────────────────────────────────────────────
const ENGAGED_SWITCH = {
  id: "default",
  engaged: true,
  reason: "incident 123",
  engagedBy: "eason",
  engagedAt: new Date("2026-07-24T12:00:00.000Z"),
  updatedAt: new Date("2026-07-24T12:00:00.000Z"),
};

describe("disburseEscrowCycle — kill switch refuses on the CONNECT rail", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-c1", amount: 100 })]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({
      stripeAccountId: "acct_123",
      status: "READY",
    });
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
  });

  it("REFUSES before createTransfer — no money leaves Stripe", async () => {
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);

    const result = await disburseEscrowCycle("cycle-1");

    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(result.legs[0]).toMatchObject({
      rail: "CONNECT",
      paidCount: 0,
      failedCount: 0,
      killSwitchRefusedCount: 1,
    });
    expect(result.legs[0].held).toMatchObject({ reason: "KILL_SWITCH" });
  });

  it("leaves the payment CLEAN — never claimed, never ledgered, reservation untouched", async () => {
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);

    await disburseEscrowCycle("cycle-1");

    // The whole "resumable, not half-claimed" guarantee in three assertions:
    // no status write at all, no ledger entry, no reservation release.
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockPostLedgerEntryInTx).not.toHaveBeenCalled();
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockReleaseReservation).not.toHaveBeenCalled();
  });

  it("raises a CRITICAL alert naming who engaged it", async () => {
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);

    await disburseEscrowCycle("cycle-1");

    const alerts = mockRecordAlert.mock.calls.map((c) => c[0]);
    const engaged = alerts.filter((a) => a.code === "ESCROW_KILL_SWITCH_ENGAGED");
    expect(engaged.length).toBeGreaterThan(0);
    expect(engaged.every((a) => a.severity === "CRITICAL")).toBe(true);
    expect(engaged.some((a) => String(a.message).includes("eason"))).toBe(true);
  });

  it("PAYS NORMALLY once disengaged — the refused payment needs no operator action", async () => {
    // Tick 1: switch engaged.
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);
    const held = await disburseEscrowCycle("cycle-1");
    expect(held.legs[0].killSwitchRefusedCount).toBe(1);
    expect(mockCreateTransfer).not.toHaveBeenCalled();

    // Tick 2: operator disengages. Nothing else changes — same PENDING row,
    // same OPEN reservation. This is the whole point of refusing pre-claim.
    mockKillSwitchFindUnique.mockResolvedValue({ ...ENGAGED_SWITCH, engaged: false });
    mockCreateTransfer.mockResolvedValue({ id: "tr_1" });

    const paid = await disburseEscrowCycle("cycle-1");

    expect(mockCreateTransfer).toHaveBeenCalledTimes(1);
    expect(paid.legs[0]).toMatchObject({
      rail: "CONNECT",
      paidCount: 1,
      paidCents: 10_000,
      killSwitchRefusedCount: 0,
    });
    expect(paid.legs[0].held).toBeNull();
  });
});

describe("disburseEscrowCycle — kill switch refuses on the WISE rail", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-w1", amount: 50 })]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      {
        creatorId: "creator-1",
        method: "WISE",
        details: JSON.stringify({ wiseEmail: "creator@example.com" }),
      },
    ]);
    mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
  });

  it("REFUSES before sendWisePayoutWithCredentials — no Wise transfer is created", async () => {
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);

    const result = await disburseEscrowCycle("cycle-1");

    expect(mockSendWise).not.toHaveBeenCalled();
    expect(result.legs[0]).toMatchObject({
      rail: "WISE",
      paidCount: 0,
      failedCount: 0,
      killSwitchRefusedCount: 1,
    });
    expect(result.legs[0].held).toMatchObject({ reason: "KILL_SWITCH" });
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
  });

  it("PAYS NORMALLY once disengaged", async () => {
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);
    await disburseEscrowCycle("cycle-1");
    expect(mockSendWise).not.toHaveBeenCalled();

    mockKillSwitchFindUnique.mockResolvedValue({ ...ENGAGED_SWITCH, engaged: false });
    mockSendWise.mockResolvedValue({ ok: true, transferId: 999, fundingOutcome: "COMPLETED" });

    const paid = await disburseEscrowCycle("cycle-1");

    expect(mockSendWise).toHaveBeenCalledTimes(1);
    expect(paid.legs[0]).toMatchObject({ rail: "WISE", paidCount: 1, paidCents: 5_000 });
  });
});

describe("disburseEscrowCycle — kill switch refuses on the PAYPAL rail", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-p1", amount: 25 })]);
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      {
        creatorId: "creator-1",
        method: "PAYPAL",
        details: JSON.stringify({ paypalEmail: "creator@example.com" }),
      },
    ]);
    mockCheckPayPal.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
  });

  it("REFUSES before sendPayPalPayoutWithCredentials — no payout batch is created", async () => {
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);

    const result = await disburseEscrowCycle("cycle-1");

    expect(mockSendPayPal).not.toHaveBeenCalled();
    expect(result.legs[0]).toMatchObject({
      rail: "PAYPAL",
      paidCount: 0,
      failedCount: 0,
      killSwitchRefusedCount: 1,
    });
    expect(result.legs[0].held).toMatchObject({ reason: "KILL_SWITCH" });
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
  });

  it("PAYS NORMALLY once disengaged", async () => {
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);
    await disburseEscrowCycle("cycle-1");
    expect(mockSendPayPal).not.toHaveBeenCalled();

    mockKillSwitchFindUnique.mockResolvedValue({ ...ENGAGED_SWITCH, engaged: false });
    mockSendPayPal.mockResolvedValue({ ok: true, payoutBatchId: "pb_1" });

    const paid = await disburseEscrowCycle("cycle-1");

    expect(mockSendPayPal).toHaveBeenCalledTimes(1);
    expect(paid.legs[0]).toMatchObject({ rail: "PAYPAL", paidCount: 1, paidCents: 2_500 });
  });
});

describe("disburseEscrowCycle — kill switch: store unreachable", () => {
  beforeEach(() => {
    mockPaymentFindMany.mockResolvedValue([payment({ id: "pay-c1", amount: 100 })]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([{ userId: "creator-1" }]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({
      stripeAccountId: "acct_123",
      status: "READY",
    });
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockCreateTransfer.mockResolvedValue({ id: "tr_1" });
  });

  it("FAILS OPEN — a store blip does not freeze creator payments — but alerts CRITICAL", async () => {
    mockKillSwitchFindUnique.mockRejectedValue(new Error("pool timeout"));

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0].paidCount).toBe(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        code: "ESCROW_KILL_SWITCH_UNREADABLE",
      }),
    );
  });

  it("FAILS CLOSED once this process has already observed the switch engaged", async () => {
    // Tick 1: engaged, observed. Latches.
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);
    await disburseEscrowCycle("cycle-1");

    // Tick 2: store falls over. The brake must NOT silently release.
    mockKillSwitchFindUnique.mockRejectedValue(new Error("connection reset"));
    const result = await disburseEscrowCycle("cycle-1");

    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(result.legs[0].killSwitchRefusedCount).toBe(1);
  });
});

describe("disburseEscrowCycle — kill switch is per-candidate, not per-leg", () => {
  it("refuses EVERY candidate in a multi-creator leg", async () => {
    mockPaymentFindMany.mockResolvedValue([
      payment({ id: "pay-c1", creatorId: "creator-1", amount: 100 }),
      payment({
        id: "pay-c2",
        creatorId: "creator-2",
        amount: 100,
        creator: { id: "creator-2", name: "Creator Two", email: "c2@example.com" },
      }),
    ]);
    mockPayCycleEntryFindMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: 100 },
      { creatorId: "creator-2", totalPay: 100 },
    ]);
    mockConnectedPayoutAccountFindMany.mockResolvedValue([
      { userId: "creator-1" },
      { userId: "creator-2" },
    ]);
    mockConnectedPayoutAccountFindUnique.mockResolvedValue({
      stripeAccountId: "acct_123",
      status: "READY",
    });
    mockCheckStripe.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
    mockKillSwitchFindUnique.mockResolvedValue(ENGAGED_SWITCH);

    const result = await disburseEscrowCycle("cycle-1");

    expect(mockCreateTransfer).not.toHaveBeenCalled();
    expect(result.legs[0].killSwitchRefusedCount).toBe(2);
    // Re-read per candidate: 2 candidates => 2 store reads. This is what
    // bounds the delay to ONE payment rather than a whole leg.
    expect(mockKillSwitchFindUnique).toHaveBeenCalledTimes(2);
  });
});
