/**
 * `refundCredits` (lib/credits/refund.ts) — spec Q3: "refund on permanent
 * failure".
 *
 * The two properties that make refunds safe, and the reason the spec doc calls
 * refund correctness "the hard part":
 *   1. IDEMPOTENT — a redelivered worker failure event cannot double-refund.
 *   2. BOUNDED BY THE ORIGINAL CHARGE — the total ever refunded for one
 *      reference can never exceed what was debited for that same reference, so
 *      a buggy caller cannot mint credits out of a failure.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// vi.mock is HOISTED above every top-level const, so the factory cannot close
// over a `const fp` — it would read it before initialization. Same fix as
// lib/escrow/__tests__/ledger.test.ts: a hoisted holder plus a Proxy that
// re-reads `holder.current` on EVERY property access, so the production
// module can capture `prisma` at import time while the fake is swapped in
// afterwards. The fake's methods close over their Maps and never use `this`,
// so calling them through the Proxy is safe.
const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { debitCredits } from "@/lib/credits/debit";
import { refundCredits } from "@/lib/credits/refund";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { assertCreditInvariant, postCreditEntry } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { RefundExceedsChargeError } from "@/lib/credits/errors";

beforeEach(() => {
  fp.reset();
});

const EDIT_REF = { refType: "EDIT_JOB", refId: "job_1" };

async function fundAndCharge(credits: number) {
  await getOrCreateCreditAccount("u1");
  await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits });
  await debitCredits({
    userId: "u1",
    plan: "PRO",
    action: "EDIT",
    ...EDIT_REF,
    idempotencyKey: "charge",
  });
}

describe("refundCredits — the happy path", () => {
  it("refunds the full charge for a reference by default and restores the balance", async () => {
    await fundAndCharge(10); // 10 granted, 4 charged -> 6
    const res = await refundCredits({ userId: "u1", ...EDIT_REF, idempotencyKey: "r1" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.refundedCredits).toBe(4);
    expect(res.balanceCredits).toBe(10);
  });

  it("posts a REFUND entry carrying the same reference", async () => {
    await fundAndCharge(10);
    await refundCredits({ userId: "u1", ...EDIT_REF, idempotencyKey: "r1" });
    const entry = [...fp.ledgerEntries.values()].find((e) => e.type === "REFUND")!;
    expect(entry.amountCredits).toBe(4);
    expect(entry.refType).toBe("EDIT_JOB");
    expect(entry.refId).toBe("job_1");
  });

  it("reverses lifetimeSpentCredits so the rollup reflects the net spend", async () => {
    await fundAndCharge(10);
    await refundCredits({ userId: "u1", ...EDIT_REF, idempotencyKey: "r1" });
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.lifetimeSpentCredits.toNumber()).toBe(0);
  });

  it("supports an explicit PARTIAL refund", async () => {
    await fundAndCharge(10);
    const res = await refundCredits({
      userId: "u1",
      ...EDIT_REF,
      credits: 1,
      idempotencyKey: "r1",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.refundedCredits).toBe(1);
    expect(res.balanceCredits).toBe(7);
  });
});

describe("refundCredits — IDEMPOTENT (cannot double-refund)", () => {
  it("a replayed idempotencyKey refunds once and reports duplicate", async () => {
    await fundAndCharge(10);
    const first = await refundCredits({ userId: "u1", ...EDIT_REF, idempotencyKey: "same" });
    const second = await refundCredits({ userId: "u1", ...EDIT_REF, idempotencyKey: "same" });

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("unreachable");
    expect(second.duplicate).toBe(true);
    expect(second.balanceCredits).toBe(10);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "REFUND")).toHaveLength(1);
  });

  it("a SECOND refund attempt with a DIFFERENT key still cannot refund again — the reference is exhausted", async () => {
    // The dangerous case: a worker that regenerates its idempotency key (a new
    // attempt id, a restarted job) would slip past key-based dedupe entirely.
    // The per-reference bound is what stops it.
    await fundAndCharge(10);
    await refundCredits({ userId: "u1", ...EDIT_REF, idempotencyKey: "key-A" });
    const res = await refundCredits({ userId: "u1", ...EDIT_REF, idempotencyKey: "key-B" });

    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("NOTHING_TO_REFUND");
    // Balance did NOT climb past the original grant — no credits were minted.
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(10);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "REFUND")).toHaveLength(1);
  });

  it("two partial refunds cannot together exceed the charge", async () => {
    await fundAndCharge(10);
    await refundCredits({ userId: "u1", ...EDIT_REF, credits: 3, idempotencyKey: "p1" });
    // 1 credit of the 4-credit charge remains refundable.
    await expect(
      refundCredits({ userId: "u1", ...EDIT_REF, credits: 2, idempotencyKey: "p2" }),
    ).rejects.toThrow(RefundExceedsChargeError);

    const ok = await refundCredits({
      userId: "u1",
      ...EDIT_REF,
      credits: 1,
      idempotencyKey: "p3",
    });
    expect(ok.ok).toBe(true);
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(10);
  });
});

describe("refundCredits — BOUNDED by the original charge", () => {
  it("refuses to refund MORE than was charged for that reference", async () => {
    await fundAndCharge(10);
    await expect(
      refundCredits({ userId: "u1", ...EDIT_REF, credits: 5, idempotencyKey: "toomuch" }),
    ).rejects.toThrow(RefundExceedsChargeError);
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(6); // unchanged
  });

  it("refuses a refund for a reference that was NEVER charged (no free credits)", async () => {
    await fundAndCharge(10);
    const res = await refundCredits({
      userId: "u1",
      refType: "EDIT_JOB",
      refId: "never-charged",
      idempotencyKey: "phantom",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("NOTHING_TO_REFUND");
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(6);
  });

  it("the bound is PER REFERENCE — refunding job_1 does not consume job_2's headroom", async () => {
    await getOrCreateCreditAccount("u1");
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 20 });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "job_1",
      idempotencyKey: "c1",
    });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "job_2",
      idempotencyKey: "c2",
    });

    await refundCredits({
      userId: "u1",
      refType: "EDIT_JOB",
      refId: "job_1",
      idempotencyKey: "r1",
    });
    const second = await refundCredits({
      userId: "u1",
      refType: "EDIT_JOB",
      refId: "job_2",
      idempotencyKey: "r2",
    });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("unreachable");
    expect(second.refundedCredits).toBe(4);
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(20);
  });

  it("refType is part of the reference identity — the same refId under another refType is a different charge", async () => {
    await fundAndCharge(10); // charged under EDIT_JOB/job_1
    const res = await refundCredits({
      userId: "u1",
      refType: "SCHEDULED_POST_GROUP",
      refId: "job_1",
      idempotencyKey: "wrong-type",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("NOTHING_TO_REFUND");
  });

  it("rejects a non-positive or non-half-credit explicit refund amount", async () => {
    // ⬅️ UPDATED 2026-08-12: 1.5 used to be rejected as "fractional"; rate
    // table v3 prices PREMIUM_POST per platform at 0.5 credits each, so a
    // PARTIAL refund of a multi-platform debit is legitimately a half-credit
    // amount now (see the passing case below). What is still rejected is a
    // NON-half-credit fraction — 0.3 is not a multiple of 0.5.
    await fundAndCharge(10);
    await expect(
      refundCredits({ userId: "u1", ...EDIT_REF, credits: 0, idempotencyKey: "z" }),
    ).rejects.toThrow();
    await expect(
      refundCredits({ userId: "u1", ...EDIT_REF, credits: -1, idempotencyKey: "n" }),
    ).rejects.toThrow();
    await expect(
      refundCredits({ userId: "u1", ...EDIT_REF, credits: 0.3, idempotencyKey: "f" }),
    ).rejects.toThrow();
  });

  it("accepts a half-credit partial refund amount (a multi-platform PREMIUM_POST debit's partial give-back)", async () => {
    await fundAndCharge(10);
    const res = await refundCredits({
      userId: "u1",
      ...EDIT_REF,
      credits: 1.5,
      idempotencyKey: "half-credit-partial",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.refundedCredits).toBe(1.5);
  });

  it("a user with NO credit account is a typed no-op, NOT a throw — this is what keeps the worker safe for LITE users", async () => {
    // The worker calls refund on a permanent publish failure without knowing the
    // user's tier, and a LITE user legitimately has no CreditAccount (owner spec
    // Q8). Throwing here would crash the failure handler on every LITE failure.
    const res = await refundCredits({ userId: "ghost", ...EDIT_REF, idempotencyKey: "g" });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("NOTHING_TO_REFUND");
    expect(res.chargedCredits).toBe(0);
    // And it certainly did not materialise an account as a side effect.
    expect(fp.accounts.size).toBe(0);
  });
});

describe("refundCredits — leaves the ledger reconciled", () => {
  it("cached balance equals the entry sum after charge + partial refunds", async () => {
    await fundAndCharge(10);
    await refundCredits({ userId: "u1", ...EDIT_REF, credits: 2, idempotencyKey: "r1" });
    await refundCredits({ userId: "u1", ...EDIT_REF, credits: 2, idempotencyKey: "r2" });
    const accountId = [...fp.accounts.keys()][0];
    const derived = await assertCreditInvariant(accountId);
    expect(derived.balanceCredits).toBe(10);
  });
});

describe("scheduled-post refund ownership", () => {
  async function chargePost() {
    await getOrCreateCreditAccount("u1");
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    await debitCredits({ userId: "u1", plan: "PRO", action: "EDIT", refType: "SCHEDULED_POST", refId: "post-refund", idempotencyKey: "post-charge" });
  }
  const input = { userId: "u1", refType: "SCHEDULED_POST", refId: "post-refund", idempotencyKey: "post-refund" };
  it.each(["SWELLO", "UNKNOWN"])("throws for %s without a refund entry", async publishTransport => {
    await chargePost();
    fp.scheduledPosts.set(input.refId, { userId: "u1", publishTransport });
    await expect(refundCredits(input)).rejects.toMatchObject({ name: "ScheduledPostRefundRefusal", reason: "TRANSPORT_OWNED" });
    expect([...fp.ledgerEntries.values()].filter(e => e.type === "REFUND")).toHaveLength(0);
  });
  it("refuses a foreign owner's post", async () => {
    await chargePost(); fp.scheduledPosts.set(input.refId, { userId: "other", publishTransport: null });
    await expect(refundCredits(input)).rejects.toMatchObject({ reason: "OWNER_MISMATCH" });
  });
  it("acknowledges an exact historical receipt before checking new transport", async () => {
    await chargePost(); fp.scheduledPosts.set(input.refId, { userId: "u1", publishTransport: null });
    await refundCredits(input);
    fp.scheduledPosts.set(input.refId, { userId: "u1", publishTransport: "SWELLO" });
    expect(await refundCredits(input)).toMatchObject({ ok: true, duplicate: true, refundedCredits: 4 });
  });
});

describe("refundCredits — restore packs first (LIFO vs plan-first spend)", () => {
  async function purchaseTopUp(userId: string, credits: number, key: string) {
    const account = await getOrCreateCreditAccount(userId);
    return postCreditEntry({
      creditAccountId: account.id,
      type: "TOPUP",
      amountCredits: credits,
      refType: "STRIPE_TOPUP",
      refId: key,
      idempotencyKey: key,
    });
  }

  it("a partial refund of a mixed spend restores purchased leftover first", async () => {
    await getOrCreateCreditAccount("u1");
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 2 });
    await purchaseTopUp("u1", 10, "pack-1");
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      ...EDIT_REF,
      idempotencyKey: "mixed-charge",
    });
    // EDIT = 4: 2 from plan + 2 from pack. Refund 3 → 2 pack + 1 plan.
    const res = await refundCredits({
      userId: "u1",
      ...EDIT_REF,
      credits: 3,
      idempotencyKey: "mixed-refund",
    });
    expect(res.ok).toBe(true);
    const refund = [...fp.ledgerEntries.values()].find((e) => e.type === "REFUND")!;
    expect(refund.planAmountCredits).toBe(1);
    const account = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(account?.planBalanceCredits.toNumber()).toBe(1);
  });
});
