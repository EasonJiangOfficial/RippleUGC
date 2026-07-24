/**
 * Pay stack 3 — maturity payments dispatch primitives
 * (lib/escrow/maturity-dispatch.ts), the maturity-window equivalents of
 * lib/escrow/disburse.ts's per-Payment claim/revert/fingerprint helpers.
 *
 * Covers the brief's dispatch-helper requirements directly (routes are tested
 * separately):
 *   - escrow-backed vs non-escrow DETECTION keyed on the FROZEN settlement
 *     state (existence of an EscrowMaturityReservation), never a live flag;
 *   - atomic claim (PENDING/APPROVED → SENT) that can never double-send, and
 *     revert (SENT → FAILED) that no-ops off a non-SENT row;
 *   - recipient-fingerprint FREEZE-on-first / VERIFY-on-retry, including the
 *     fail-closed path when ENCRYPTION_KEY is absent and the drift 409;
 *   - the reopen-on-failure / re-consume-on-retry escrow wrappers and the
 *     alreadyReversed signal getMaturityEscrowContext derives from the ledger.
 *
 * Uses a REAL recipientFingerprint (deterministic HMAC over a stubbed
 * ENCRYPTION_KEY) rather than a stand-in, so the freeze/verify math is the
 * production one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";

const fake = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return (fake.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));

import { postLedgerEntry } from "@/lib/escrow/ledger";
import { createEscrowMaturityReservationInTx, postMaturityPayoutLedgerEntryInTx } from "@/lib/escrow/maturity-reservation";
import {
  isEscrowBackedMaturityPayment,
  getMaturityEscrowContext,
  claimMaturityPayment,
  revertMaturityClaim,
  freezeOrVerifyMaturityRecipientFingerprint,
  reopenMaturityEscrowOnFailure,
  consumeMaturityEscrowOnRetrySuccess,
  upsertMaturityPaymentTransaction,
  maturityReversalKey,
  maturityRetryConsumeKey,
} from "@/lib/escrow/maturity-dispatch";

const ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
  vi.stubEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Seed a maturity payment row (the table settleCycleMaturity fills — here a
 * direct seed since settlement is out of scope for this suite). */
function seedPayment(over: Partial<Parameters<typeof fp.client.payCycleMaturityPayment.create>[0]["data"]> = {}) {
  return fp.client.payCycleMaturityPayment.create({
    data: {
      id: "mp_1",
      settlementId: "settle_1",
      brandId: "brand_1",
      creatorId: "creator_1",
      amount: 1_000, // $1,000 → 100,000c
      currency: "USD",
      method: "WISE",
      status: "PENDING",
      ...over,
    },
  });
}

/** Fund an account and reserve+consume a settlement, mirroring settle time —
 * leaves the reservation CONSUMED, ready for a dispatch failure/reversal. */
async function seedSettledEscrow(settlementId: string, cents: number) {
  const account = await fp.client.escrowAccount.create({ data: { brandId: "brand_1" } });
  await postLedgerEntry({
    escrowAccountId: account.id,
    type: "DEPOSIT",
    amountCents: cents,
    idempotencyKey: `seed:${account.id}`,
  });
  await createEscrowMaturityReservationInTx(fp.tx, {
    escrowAccountId: account.id,
    settlementId,
    amountCents: cents,
  });
  await postMaturityPayoutLedgerEntryInTx(fp.tx, {
    escrowAccountId: account.id,
    settlementId,
    amountCents: cents,
    idempotencyKey: `maturity-settle:${settlementId}`,
  });
  return account.id;
}

describe("isEscrowBackedMaturityPayment — frozen-settlement detection", () => {
  it("is TRUE when an EscrowMaturityReservation exists for the payment's settlement", async () => {
    await seedPayment();
    await fp.client.escrowMaturityReservation.create({
      data: { escrowAccountId: "acct_x", brandId: "brand_1", settlementId: "settle_1", amountCents: 100_000 },
    });
    expect(await isEscrowBackedMaturityPayment("mp_1")).toBe(true);
  });

  it("is FALSE when NO reservation exists for the settlement (non-escrow brand lane)", async () => {
    await seedPayment();
    expect(await isEscrowBackedMaturityPayment("mp_1")).toBe(false);
  });

  it("is FALSE (never throws) for a missing maturity payment", async () => {
    expect(await isEscrowBackedMaturityPayment("does-not-exist")).toBe(false);
  });

  it("marker TRUE wins WITHOUT probing — escrowBacked:true returns true even when no reservation exists", async () => {
    await seedPayment({ escrowBacked: true });
    // No reservation seeded — the pre-rolling probe would have said false; the
    // per-payment marker is now authoritative.
    expect(await isEscrowBackedMaturityPayment("mp_1")).toBe(true);
  });

  it("marker FALSE wins over a live reservation — a later off-escrow wave's row is not mis-detected", async () => {
    await seedPayment({ escrowBacked: false });
    // The settlement's (now multi-wave) reservation exists for SOME other wave…
    await fp.client.escrowMaturityReservation.create({
      data: { escrowAccountId: "acct_x", brandId: "brand_1", settlementId: "settle_1", amountCents: 100_000 },
    });
    // …but THIS payment was funded off-escrow, so the marker says false.
    expect(await isEscrowBackedMaturityPayment("mp_1")).toBe(false);
  });

  it("NULL marker (legacy row) falls back to the reservation probe", async () => {
    await seedPayment({ escrowBacked: null });
    await fp.client.escrowMaturityReservation.create({
      data: { escrowAccountId: "acct_x", brandId: "brand_1", settlementId: "settle_1", amountCents: 100_000 },
    });
    expect(await isEscrowBackedMaturityPayment("mp_1")).toBe(true);
  });
});

describe("getMaturityEscrowContext", () => {
  it("returns null for a NON-escrow payment (no reservation)", async () => {
    await seedPayment();
    expect(await getMaturityEscrowContext("mp_1")).toBeNull();
  });

  it("returns null when the marker is FALSE even though the settlement's reservation exists (another wave's)", async () => {
    await seedPayment({ amount: 1_000, escrowBacked: false });
    await seedSettledEscrow("settle_1", 100_000); // reservation exists for the settlement
    // This payment is off-escrow → no escrow consume/reverse path for it.
    expect(await getMaturityEscrowContext("mp_1")).toBeNull();
  });

  it("loads context when the marker is TRUE (escrow-backed wave)", async () => {
    await seedPayment({ amount: 1_000, escrowBacked: true });
    const accountId = await seedSettledEscrow("settle_1", 100_000);
    const ctx = await getMaturityEscrowContext("mp_1");
    expect(ctx).toEqual({
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
      alreadyReversed: false,
    });
  });

  it("returns the escrow context with this payment's own cents and alreadyReversed=false before any reversal", async () => {
    await seedPayment({ amount: 1_000 });
    const accountId = await seedSettledEscrow("settle_1", 100_000);

    const ctx = await getMaturityEscrowContext("mp_1");
    expect(ctx).toEqual({
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
      alreadyReversed: false,
    });
  });

  it("reports alreadyReversed=true once a reversal ledger entry exists for the payment", async () => {
    await seedPayment({ amount: 1_000 });
    const accountId = await seedSettledEscrow("settle_1", 100_000);

    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });

    const ctx = await getMaturityEscrowContext("mp_1");
    expect(ctx?.alreadyReversed).toBe(true);
    // The reversal entry is keyed exactly maturity-reversal:<id>.
    expect(
      await fp.client.escrowLedgerEntry.findUnique({
        where: { idempotencyKey: maturityReversalKey("mp_1") },
      }),
    ).not.toBeNull();
  });
});

describe("claimMaturityPayment / revertMaturityClaim — atomic, idempotent", () => {
  it("claims a PENDING row to SENT once, and a second claim can NEVER re-send it", async () => {
    await seedPayment({ status: "PENDING" });

    expect(await claimMaturityPayment("mp_1", "WISE")).toBe(true);
    const afterClaim = await fp.client.payCycleMaturityPayment.findUnique({ where: { id: "mp_1" } });
    expect(afterClaim!.status).toBe("SENT");
    expect(afterClaim!.provider).toBe("WISE");
    expect(afterClaim!.sentAt).not.toBeNull();

    // Second concurrent request loses the CAS — no double-send.
    expect(await claimMaturityPayment("mp_1", "WISE")).toBe(false);
  });

  it("claims an APPROVED row too (owner had pre-approved it)", async () => {
    await seedPayment({ status: "APPROVED" });
    expect(await claimMaturityPayment("mp_1", "PAYPAL")).toBe(true);
  });

  it("reverts a SENT claim to FAILED with the reason, and no-ops off a non-SENT row", async () => {
    await seedPayment({ status: "PENDING" });
    await claimMaturityPayment("mp_1", "WISE");

    await revertMaturityClaim({ maturityPaymentId: "mp_1", failureReason: "provider rejected" });
    const failed = await fp.client.payCycleMaturityPayment.findUnique({ where: { id: "mp_1" } });
    expect(failed!.status).toBe("FAILED");
    expect(failed!.failureReason).toBe("provider rejected");

    // A second revert (already FAILED, not SENT) changes nothing.
    await revertMaturityClaim({ maturityPaymentId: "mp_1", failureReason: "overwrite attempt" });
    const stillFailed = await fp.client.payCycleMaturityPayment.findUnique({ where: { id: "mp_1" } });
    expect(stillFailed!.failureReason).toBe("provider rejected");
  });
});

describe("freezeOrVerifyMaturityRecipientFingerprint — freeze-on-first / verify-on-retry", () => {
  it("FREEZES the destination on the first dispatch and matches it on a legitimate retry", async () => {
    await seedPayment({ recipientFingerprint: null });

    const first = await freezeOrVerifyMaturityRecipientFingerprint({
      maturityPaymentId: "mp_1",
      method: "WISE",
      wiseEmail: "creator@example.com",
    });
    expect(first).toEqual({ ok: true });
    const frozen = (await fp.client.payCycleMaturityPayment.findUnique({ where: { id: "mp_1" } }))!
      .recipientFingerprint;
    expect(frozen).toBeTruthy();

    // Same destination on retry → still ok, fingerprint unchanged.
    const retry = await freezeOrVerifyMaturityRecipientFingerprint({
      maturityPaymentId: "mp_1",
      method: "WISE",
      wiseEmail: "creator@example.com",
    });
    expect(retry).toEqual({ ok: true });
    expect(
      (await fp.client.payCycleMaturityPayment.findUnique({ where: { id: "mp_1" } }))!.recipientFingerprint,
    ).toBe(frozen);
  });

  it("REFUSES (ok:false, 'destination changed') when the destination drifted since it was frozen", async () => {
    await seedPayment({ recipientFingerprint: null });
    await freezeOrVerifyMaturityRecipientFingerprint({
      maturityPaymentId: "mp_1",
      method: "WISE",
      wiseEmail: "creator@example.com",
    });

    const drifted = await freezeOrVerifyMaturityRecipientFingerprint({
      maturityPaymentId: "mp_1",
      method: "WISE",
      wiseEmail: "attacker@evil.com", // creator's Wise email changed
    });
    expect(drifted.ok).toBe(false);
    expect(drifted.ok === false && drifted.reason).toMatch(/destination changed/i);
  });

  it("fails CLOSED (ok:false) when ENCRYPTION_KEY is absent — never emits an unkeyed fingerprint", async () => {
    await seedPayment({ recipientFingerprint: null });
    vi.stubEnv("ENCRYPTION_KEY", "");

    const res = await freezeOrVerifyMaturityRecipientFingerprint({
      maturityPaymentId: "mp_1",
      method: "WISE",
      wiseEmail: "creator@example.com",
    });
    expect(res.ok).toBe(false);
    // Nothing frozen.
    expect(
      (await fp.client.payCycleMaturityPayment.findUnique({ where: { id: "mp_1" } }))!.recipientFingerprint,
    ).toBeNull();
  });

  it("returns ok:false for a missing payment (after a successful fingerprint compute)", async () => {
    const res = await freezeOrVerifyMaturityRecipientFingerprint({
      maturityPaymentId: "ghost",
      method: "WISE",
      wiseEmail: "creator@example.com",
    });
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.reason).toMatch(/not found/i);
  });
});

describe("reopen-on-failure / re-consume-on-retry wrappers", () => {
  it("reopenMaturityEscrowOnFailure credits the reservation back (idempotent) then re-consume draws it under the retry key", async () => {
    const accountId = await seedSettledEscrow("settle_1", 100_000);

    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    let account = await fp.client.escrowAccount.findUnique({ where: { id: accountId } });
    expect(account!.reservedCents).toBe(100_000);
    const [reservation] = await fp.client.escrowMaturityReservation.findMany({});
    expect(reservation.status).toBe("OPEN");

    // Idempotent — a repeat failure never double-credits.
    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    account = await fp.client.escrowAccount.findUnique({ where: { id: accountId } });
    expect(account!.reservedCents).toBe(100_000);

    // A successful retry re-consumes under the fresh retry key.
    await consumeMaturityEscrowOnRetrySuccess({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    account = await fp.client.escrowAccount.findUnique({ where: { id: accountId } });
    expect(account!.reservedCents).toBe(0);
    expect(
      await fp.client.escrowLedgerEntry.findUnique({
        where: { idempotencyKey: maturityRetryConsumeKey("mp_1") },
      }),
    ).not.toBeNull();
  });
});

describe("upsertMaturityPaymentTransaction — 1:1 audit row", () => {
  it("creates on first call and updates the SAME row on a later call", async () => {
    await upsertMaturityPaymentTransaction({
      maturityPaymentId: "mp_1",
      provider: "WISE",
      providerPayoutId: "tr_1",
      providerStatus: "CREATED",
    });
    await upsertMaturityPaymentTransaction({
      maturityPaymentId: "mp_1",
      provider: "WISE",
      providerPayoutId: "tr_1",
      providerStatus: "SENT",
    });

    expect(fp.maturityPaymentTransactions.size).toBe(1);
    const row = await fp.client.payCycleMaturityPaymentTransaction.findUnique({
      where: { maturityPaymentId: "mp_1" },
    });
    expect(row!.providerStatus).toBe("SENT");
  });
});
