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
 *   - the reopen-on-failure / re-consume-before-send escrow wrappers, the fact
 *     that getMaturityEscrowContext carries NO funded/unfunded hint (it is a
 *     pre-lock read, so such a hint is stale by construction — round 5, FIX 3),
 *     the ATTEMPT-SCOPED idempotency keys that let a payment fail and retry
 *     more than once without a key collision, the refusal to report a
 *     duplicate ledger post as a real one (round 5, FIX 4), and the re-arm
 *     headroom read the PATCH recovery route uses.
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
import {
  createEscrowMaturityReservationInTx,
  postMaturityPayoutLedgerEntryInTx,
  DuplicateMaturityLedgerEntryError,
} from "@/lib/escrow/maturity-reservation";
import { __resetEscrowKillSwitchStateForTests } from "@/lib/escrow/kill-switch";
import {
  assertEscrowMaturityDispatchAllowed,
  isEscrowBackedMaturityPayment,
  getMaturityEscrowContext,
  claimMaturityPayment,
  revertMaturityClaim,
  freezeOrVerifyMaturityRecipientFingerprint,
  reopenMaturityEscrowOnFailure,
  consumeMaturityEscrowForRetryDispatch,
  checkMaturityRearmEscrowHeadroomInTx,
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
  __resetEscrowKillSwitchStateForTests();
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
    });
  });

  it("returns the escrow context with this payment's own cents", async () => {
    await seedPayment({ amount: 1_000 });
    const accountId = await seedSettledEscrow("settle_1", 100_000);

    const ctx = await getMaturityEscrowContext("mp_1");
    expect(ctx).toEqual({
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
  });

  it("carries NO funded/unfunded hint — the shape is identical before and after a reversal (round 5, FIX 3)", async () => {
    await seedPayment({ amount: 1_000 });
    const accountId = await seedSettledEscrow("settle_1", 100_000);

    const before = await getMaturityEscrowContext("mp_1");

    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });

    // This context is loaded before the claim and outside every lock, so any
    // funded/unfunded flag on it is stale the instant it is returned — a stale
    // FALSE used to make the dispatch route skip the debit and send unbacked.
    // The routing shape must therefore be INSENSITIVE to funding state; the
    // authoritative answer lives under the escrow-account lock (asserted next).
    const after = await getMaturityEscrowContext("mp_1");
    expect(after).toEqual(before);
    expect(after).not.toHaveProperty("needsConsume");

    // …and the under-lock consume is what actually notices the reversal: it
    // no-ops while funded, and genuinely posts once the reversal has handed the
    // cents back. That is the property the route now relies on.
    expect(
      await consumeMaturityEscrowForRetryDispatch({
        maturityPaymentId: "mp_1",
        escrowAccountId: accountId,
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).toEqual({ posted: true });

    // The reversal entry is keyed with the ATTEMPT INDEX — the first reversal
    // is :1, so the second can never collide with it.
    expect(
      await fp.client.escrowLedgerEntry.findUnique({
        where: { idempotencyKey: maturityReversalKey("mp_1", 1) },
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

    // A retry re-consumes under the fresh ATTEMPT-1 retry key, BEFORE its send.
    await consumeMaturityEscrowForRetryDispatch({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    account = await fp.client.escrowAccount.findUnique({ where: { id: accountId } });
    expect(account!.reservedCents).toBe(0);
    expect(
      await fp.client.escrowLedgerEntry.findUnique({
        where: { idempotencyKey: maturityRetryConsumeKey("mp_1", 1) },
      }),
    ).not.toBeNull();
  });

  it("a SECOND failure/retry cycle pairs its own keys — reversal #2 really posts instead of no-opping", async () => {
    const accountId = await seedSettledEscrow("settle_1", 100_000);

    // ── attempt 1: fail → reverse, re-arm → consume before send.
    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    await consumeMaturityEscrowForRetryDispatch({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    expect(
      (await fp.client.escrowAccount.findUnique({ where: { id: accountId } }))!.reservedCents,
    ).toBe(0);

    // ── attempt 2 fails too. Under the OLD fixed keys this reversal re-used the
    // already-spent `maturity-reversal:mp_1` and silently no-opped, stranding
    // the cents CONSUMED forever (reservedCents stuck at 0) — and the NEXT
    // retry's consume would then have re-used the spent retry key and no-opped
    // too, letting a send proceed against a debit that never happened.
    const posted = await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    expect(posted).toEqual({ posted: true });
    expect(
      (await fp.client.escrowAccount.findUnique({ where: { id: accountId } }))!.reservedCents,
    ).toBe(100_000);

    // ── attempt 2's re-arm consumes again, under ITS own index.
    await consumeMaturityEscrowForRetryDispatch({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    expect(
      (await fp.client.escrowAccount.findUnique({ where: { id: accountId } }))!.reservedCents,
    ).toBe(0);

    // Four DISTINCT per-payment legs, strictly alternating, each under the
    // attempt index derived from the ledger at the moment it was written.
    const legs = await fp.client.escrowLedgerEntry.findMany({
      where: { refType: "PayCycleMaturityPayment", refId: "mp_1" },
    });
    expect(legs.map((l: { idempotencyKey: string }) => l.idempotencyKey)).toEqual([
      maturityReversalKey("mp_1", 1),
      maturityRetryConsumeKey("mp_1", 1),
      maturityReversalKey("mp_1", 2),
      maturityRetryConsumeKey("mp_1", 2),
    ]);
    expect(legs.map((l: { type: string }) => l.type)).toEqual([
      "MATURITY_PAYOUT_REVERSAL",
      "MATURITY_PAYOUT",
      "MATURITY_PAYOUT_REVERSAL",
      "MATURITY_PAYOUT",
    ]);
  });

  it("both wrappers are STATE-guarded, not key-guarded: a redundant move writes nothing", async () => {
    const accountId = await seedSettledEscrow("settle_1", 100_000);

    // Consuming a payment that is ALREADY funded (the settle-time consume
    // stands) must not draw a second time — this is what a crash between
    // revertMaturityClaim and the reversal leaves behind, and the retry must
    // send against the standing debit rather than double-debit the brand.
    expect(
      await consumeMaturityEscrowForRetryDispatch({
        maturityPaymentId: "mp_1",
        escrowAccountId: accountId,
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).toEqual({ posted: false });

    // Reversing a payment whose cents are already back must not double-credit.
    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    expect(
      await reopenMaturityEscrowOnFailure({
        maturityPaymentId: "mp_1",
        escrowAccountId: accountId,
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).toEqual({ posted: false });

    expect(
      (await fp.client.escrowAccount.findUnique({ where: { id: accountId } }))!.reservedCents,
    ).toBe(100_000);
    expect(
      (await fp.client.escrowLedgerEntry.findMany({
        where: { refType: "PayCycleMaturityPayment", refId: "mp_1" },
      })).length,
    ).toBe(1);
  });

  // ── Round 5 (FIX 4): the `duplicate` flag is no longer discarded ──────────
  // `postMaturityPayoutLedgerEntryInTx` short-circuits on an existing key and
  // returns `{ duplicate: true }` WITHOUT touching the account or the
  // reservation. Both wrappers used to await it and throw the result away, then
  // report `{ posted: true }` — so a key collision would have told the Wise
  // dispatch route "the debit is in place, go ahead and send" against a debit
  // that was never made. No collision is reachable today (the attempt index is
  // derived from the very legs the key is built from, under the same lock), so
  // these tests plant one deliberately: an entry occupying the exact key the
  // wrapper is about to derive, stamped with a refType that keeps it OUT of the
  // per-payment leg count so the state guard still says "go".

  /** Occupy `key` on this account without disturbing the per-payment counts. */
  async function plantForeignKeyCollision(accountId: string, key: string) {
    await fp.client.escrowLedgerEntry.create({
      data: {
        escrowAccountId: accountId,
        brandId: "brand_1",
        type: "ADJUSTMENT",
        amountCents: 0,
        currency: "USD",
        providerEnvironment: "LIVE",
        balanceAfterCents: 0,
        // NOT the per-payment refType, so countMaturityPaymentLegs ignores it
        // and the wrapper still derives attempt index 1.
        refType: "SomeOtherThing",
        refId: "unrelated",
        idempotencyKey: key,
        memo: null,
        createdById: null,
      },
    });
  }

  it("a DUPLICATE re-consume never reports posted:true — it raises, with no debit (FIX 4)", async () => {
    await seedPayment();
    const accountId = await seedSettledEscrow("settle_1", 100_000);
    // Reverse first so the state guard says "not funded" and the wrapper
    // actually attempts a post (attempt index 1).
    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    await plantForeignKeyCollision(accountId, maturityRetryConsumeKey("mp_1", 1));

    const before = (await fp.client.escrowAccount.findUnique({ where: { id: accountId } }))!;
    await expect(
      consumeMaturityEscrowForRetryDispatch({
        maturityPaymentId: "mp_1",
        escrowAccountId: accountId,
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).rejects.toThrow(DuplicateMaturityLedgerEntryError);

    // THE point: nothing was drawn, and the caller was told so loudly rather
    // than handed a `{ posted: true }` that would have authorised the send.
    const after = (await fp.client.escrowAccount.findUnique({ where: { id: accountId } }))!;
    expect(after.reservedCents).toBe(before.reservedCents);
    expect(after.lifetimePaidOutCents).toBe(before.lifetimePaidOutCents);
    const [reservation] = await fp.client.escrowMaturityReservation.findMany({});
    expect(reservation.consumedCents).toBe(0);
  });

  it("a DUPLICATE reversal never reports posted:true either — it raises, with no credit (FIX 4)", async () => {
    await seedPayment();
    const accountId = await seedSettledEscrow("settle_1", 100_000);
    await plantForeignKeyCollision(accountId, maturityReversalKey("mp_1", 1));

    const before = (await fp.client.escrowAccount.findUnique({ where: { id: accountId } }))!;
    await expect(
      reopenMaturityEscrowOnFailure({
        maturityPaymentId: "mp_1",
        escrowAccountId: accountId,
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).rejects.toThrow(DuplicateMaturityLedgerEntryError);

    const after = (await fp.client.escrowAccount.findUnique({ where: { id: accountId } }))!;
    expect(after.reservedCents).toBe(before.reservedCents);
    const [reservation] = await fp.client.escrowMaturityReservation.findMany({});
    expect(reservation.consumedCents).toBe(100_000); // untouched by the no-op
  });
});

describe("checkMaturityRearmEscrowHeadroomInTx — the PATCH re-arm's escrow read", () => {
  it("FUNDED: a payment whose escrow debit still stands needs no headroom at all", async () => {
    await seedPayment();
    await seedSettledEscrow("settle_1", 100_000);
    // Reservation is fully CONSUMED — zero remaining — yet the row's own debit
    // stands, so its retry consumes nothing and the guard must not refuse it.
    expect(
      await checkMaturityRearmEscrowHeadroomInTx(fp.tx, {
        maturityPaymentId: "mp_1",
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).toEqual({ ok: true, reason: "FUNDED" });
  });

  it("HEADROOM: after the reversal, the re-opened cents cover the row", async () => {
    await seedPayment();
    const accountId = await seedSettledEscrow("settle_1", 100_000);
    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    expect(
      await checkMaturityRearmEscrowHeadroomInTx(fp.tx, {
        maturityPaymentId: "mp_1",
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).toEqual({ ok: true, reason: "HEADROOM" });
  });

  it("REFUSES when a later wave has absorbed the re-opened cents", async () => {
    await seedPayment();
    const accountId = await seedSettledEscrow("settle_1", 100_000);
    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: "mp_1",
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
    });
    // A later wave consumes the reservation's whole remaining balance — which
    // includes exactly the cents this FAILED payment gave back.
    await postMaturityPayoutLedgerEntryInTx(fp.tx, {
      escrowAccountId: accountId,
      settlementId: "settle_1",
      amountCents: 100_000,
      idempotencyKey: "maturity-settle:settle_1:2",
    });

    expect(
      await checkMaturityRearmEscrowHeadroomInTx(fp.tx, {
        maturityPaymentId: "mp_1",
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).toEqual({ ok: false, remainingCents: 0, requiredCents: 100_000 });
  });

  it("NO_RESERVATION: an unfunded row on a settlement that has no reservation is never refused", async () => {
    await seedPayment();
    // Reversed (so NOT funded) but there is no reservation to read a balance
    // from — a legacy/off-escrow shape. Dispatch would take the non-escrow lane
    // and write no ledger at all, so the guard must not invent a refusal.
    await fp.client.escrowLedgerEntry.create({
      data: {
        escrowAccountId: "acct_x",
        brandId: "brand_1",
        type: "MATURITY_PAYOUT_REVERSAL",
        amountCents: 100_000,
        currency: "USD",
        providerEnvironment: "LIVE" as const,
        balanceAfterCents: 0,
        idempotencyKey: maturityReversalKey("mp_1", 1),
        refType: "PayCycleMaturityPayment",
        refId: "mp_1",
        memo: null,
        createdById: null,
      },
    });
    expect(
      await checkMaturityRearmEscrowHeadroomInTx(fp.tx, {
        maturityPaymentId: "mp_1",
        settlementId: "settle_1",
        amountCents: 100_000,
      }),
    ).toEqual({ ok: true, reason: "NO_RESERVATION" });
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

// ─────────────────────────────────────────────────────────────────────────
// EMERGENCY STOP on the maturity "Pay Now" path.
//
// app/api/brand/maturity-payments/[id]/payout/wise/route.ts dispatches a real
// platform-credentialed Wise transfer straight from a brand's click — Ripple's
// own money, on a Vercel request, never touching the Railway worker. A kill
// switch that path can walk around is not a kill switch.
// ─────────────────────────────────────────────────────────────────────────
describe("assertEscrowMaturityDispatchAllowed — the brand 'Pay Now' bypass", () => {
  it("ALLOWS dispatch when the switch is disengaged (no row at all)", async () => {
    fp.setKillSwitch(null);
    await expect(
      assertEscrowMaturityDispatchAllowed({ maturityPaymentId: "mp_1", rail: "WISE" }),
    ).resolves.toBeNull();
  });

  it("REFUSES dispatch when engaged, carrying who/why", async () => {
    fp.setKillSwitch({
      engaged: true,
      engagedBy: "eason",
      reason: "incident 123",
      engagedAt: new Date("2026-07-24T12:00:00.000Z"),
    });

    const refusal = await assertEscrowMaturityDispatchAllowed({
      maturityPaymentId: "mp_1",
      rail: "WISE",
    });

    expect(refusal).not.toBeNull();
    expect(refusal!.reason).toContain("kill switch is ENGAGED");
    expect(refusal!.reason).toContain("eason");
    expect(refusal!.reason).toContain("incident 123");
  });

  it("leaves the payment row COMPLETELY untouched — refusal happens before any claim", async () => {
    await seedPayment();
    fp.setKillSwitch({ engaged: true, engagedBy: "eason", engagedAt: new Date() });

    await assertEscrowMaturityDispatchAllowed({ maturityPaymentId: "mp_1", rail: "WISE" });

    // Still PENDING, never claimed, no fingerprint frozen, no ledger entry.
    const row = fp.maturityPayments.get("mp_1")!;
    expect(row.status).toBe("PENDING");
    expect(row.sentAt).toBeNull();
    expect(row.recipientFingerprint).toBeNull();
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("resumes cleanly once disengaged — the same payment is claimable and pays", async () => {
    await seedPayment();
    fp.setKillSwitch({ engaged: true, engagedBy: "eason", engagedAt: new Date() });
    expect(
      await assertEscrowMaturityDispatchAllowed({ maturityPaymentId: "mp_1", rail: "WISE" }),
    ).not.toBeNull();

    fp.setKillSwitch({ engaged: false });
    expect(
      await assertEscrowMaturityDispatchAllowed({ maturityPaymentId: "mp_1", rail: "WISE" }),
    ).toBeNull();

    // And the row the switch refused is still in a claimable state.
    expect(await claimMaturityPayment("mp_1", "WISE")).toBe(true);
    expect(fp.maturityPayments.get("mp_1")!.status).toBe("SENT");
  });

  it("covers the PAYPAL rail label too", async () => {
    fp.setKillSwitch({ engaged: true, engagedBy: "eason", engagedAt: new Date() });
    await expect(
      assertEscrowMaturityDispatchAllowed({ maturityPaymentId: "mp_1", rail: "PAYPAL" }),
    ).resolves.not.toBeNull();
  });
});
