/**
 * `grantCycleCredits` / `expireCycleCredits` (lib/credits/cycle.ts) — spec Q2:
 * "Monthly allotment + top-ups, unused expire".
 *
 * Both are driven by a CRON, so both must be idempotent per (user, cycle): a
 * retried, redelivered or overlapping tick must never double-grant and never
 * double-expire. That guarantee is structural — CreditCycleEvent carries a
 * UNIQUE (creditAccountId, cycleKey, kind) — not merely a matter of the caller
 * choosing a good idempotency key.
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

import { grantCycleCredits, expireCycleCredits } from "@/lib/credits/cycle";
import { debitCredits } from "@/lib/credits/debit";
import { assertCreditInvariant } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { InvalidCreditEntryError } from "@/lib/credits/errors";

beforeEach(() => {
  fp.reset();
});

describe("grantCycleCredits — the monthly allotment", () => {
  it("creates the account on first grant and credits the balance", async () => {
    const res = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    expect(res.duplicate).toBe(false);
    expect(res.grantedCredits).toBe(30);
    expect(res.balanceCredits).toBe(30);
    expect(fp.accounts.size).toBe(1);
  });

  it("records the cycle on the account and the entry", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.currentCycleKey).toBe("2026-07");
    const entry = [...fp.ledgerEntries.values()].find((e) => e.type === "GRANT")!;
    expect(entry.cycleKey).toBe("2026-07");
  });

  it("A RETRIED CRON DOES NOT DOUBLE-GRANT (same key)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const again = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });

    expect(again.duplicate).toBe(true);
    expect(again.balanceCredits).toBe(30);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "GRANT")).toHaveLength(1);
    expect(fp.cycleEvents.size).toBe(1);
  });

  it("A RETRIED CRON THAT INVENTED A FRESH IDEMPOTENCY KEY STILL DOES NOT DOUBLE-GRANT", async () => {
    // The structural guard. A cron redeployed with a new attempt id, or a
    // second worker racing the first, would defeat key-based dedupe alone.
    await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-07",
      credits: 30,
      idempotencyKey: "attempt-1",
    });
    const again = await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-07",
      credits: 30,
      idempotencyKey: "attempt-2-totally-different",
    });

    expect(again.duplicate).toBe(true);
    expect(again.balanceCredits).toBe(30);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "GRANT")).toHaveLength(1);
  });

  it("a DIFFERENT amount for an already-granted cycle is still refused as a duplicate (no top-up by re-grant)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const again = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 500 });
    expect(again.duplicate).toBe(true);
    expect(again.balanceCredits).toBe(30);
  });

  it("grants a DIFFERENT cycle normally (the guard is per cycle, not per account)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const next = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 30 });
    expect(next.duplicate).toBe(false);
    expect(next.balanceCredits).toBe(60);
  });

  it("grants two DIFFERENT users the same cycle independently", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const other = await grantCycleCredits({ userId: "u2", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    expect(other.duplicate).toBe(false);
    expect(other.balanceCredits).toBe(10);
  });

  it("rejects a non-positive or fractional allotment", async () => {
    await expect(
      grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 0 }),
    ).rejects.toThrow(InvalidCreditEntryError);
    await expect(
      grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: -5 }),
    ).rejects.toThrow(InvalidCreditEntryError);
    await expect(
      grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 1.5 }),
    ).rejects.toThrow(InvalidCreditEntryError);
  });

  it("rejects an empty cycleKey (a cycle event must name its cycle)", async () => {
    await expect(
      grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "", credits: 10 }),
    ).rejects.toThrow(InvalidCreditEntryError);
  });
});

describe("expireCycleCredits — unused credits expire, no rollover", () => {
  it("sweeps the whole remaining balance to zero", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "POST",
      refType: "SCHEDULED_POST_GROUP",
      refId: "g1",
      idempotencyKey: "d1",
    });
    const res = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(res.duplicate).toBe(false);
    expect(res.expiredCredits).toBe(29);
    expect(res.balanceCredits).toBe(0);
  });

  it("expires as a real negative EXPIRY entry, NOT a direct write to the cached balance", async () => {
    // This is what keeps reconciliation a single aggregate with no
    // cycle-scoping. If expiry reset the column instead, the cached balance
    // would permanently disagree with the entry sum.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    const entry = [...fp.ledgerEntries.values()].find((e) => e.type === "EXPIRY")!;
    expect(entry.amountCredits).toBe(-30);
    expect(entry.cycleKey).toBe("2026-07");
    const accountId = [...fp.accounts.keys()][0];
    await assertCreditInvariant(accountId);
  });

  it("EXPIRY CANNOT BE APPLIED TWICE (same key)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    const again = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });

    expect(again.duplicate).toBe(true);
    expect(again.expiredCredits).toBe(30); // reports the ORIGINAL sweep
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "EXPIRY")).toHaveLength(1);
  });

  it("EXPIRY CANNOT BE APPLIED TWICE EVEN WITH A FRESH IDEMPOTENCY KEY", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07", idempotencyKey: "try-1" });
    const again = await expireCycleCredits({
      userId: "u1",
      cycleKey: "2026-07",
      idempotencyKey: "try-2",
    });
    expect(again.duplicate).toBe(true);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "EXPIRY")).toHaveLength(1);
  });

  it("A ZERO-BALANCE EXPIRY STILL RECORDS THAT IT RAN — so a late retry cannot eat the NEXT cycle's fresh grant", async () => {
    // THE subtle bug this design exists to prevent. Expiring an already-empty
    // balance posts NO ledger entry (a zero-amount entry is never appended). If
    // that fact were not recorded, a retry of expire("2026-07") arriving AFTER
    // 2026-08 was granted would sweep 2026-08's balance under 2026-07's name.
    await getOrCreateCreditAccount("u1");
    const first = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(first.duplicate).toBe(false);
    expect(first.expiredCredits).toBe(0);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "EXPIRY")).toHaveLength(0);
    // The event row is the durable evidence.
    expect(fp.cycleEvents.size).toBe(1);

    // The next cycle is granted...
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 50 });

    // ...and the LATE RETRY of the previous cycle's expiry must be a no-op.
    const late = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(late.duplicate).toBe(true);
    expect(late.expiredCredits).toBe(0);

    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits).toBe(50); // UNTOUCHED
  });

  it("expires a DIFFERENT cycle normally", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 20 });
    const res = await expireCycleCredits({ userId: "u1", cycleKey: "2026-08" });
    expect(res.duplicate).toBe(false);
    expect(res.expiredCredits).toBe(20);
    expect(res.balanceCredits).toBe(0);
  });

  it("GRANT and EXPIRY are independent kinds for the same cycle", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    const res = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(res.duplicate).toBe(false);
    expect(fp.cycleEvents.size).toBe(2);
  });

  it("is a no-op for a user with no credit account at all", async () => {
    const res = await expireCycleCredits({ userId: "never-existed", cycleKey: "2026-07" });
    expect(res.expiredCredits).toBe(0);
    expect(res.balanceCredits).toBe(0);
  });
});

describe("cycle events — a full month reconciles", () => {
  it("grant -> spend -> expire -> grant leaves the cache equal to the entry sum at every step", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    const accountId = [...fp.accounts.keys()][0];
    await assertCreditInvariant(accountId);

    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "d",
    });
    await assertCreditInvariant(accountId);

    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    await assertCreditInvariant(accountId);

    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 10 });
    const derived = await assertCreditInvariant(accountId);
    expect(derived.balanceCredits).toBe(10);
  });
});
