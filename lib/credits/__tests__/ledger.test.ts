/**
 * The credit ledger core (lib/credits/ledger.ts) — append-only entries, a
 * cached-but-derivable balance, idempotency, and the optimistic-concurrency CAS.
 *
 * NON-VACUITY NOTE: several assertions here deliberately check the FINAL STORED
 * BALANCE rather than merely "an error was thrown". Checking only the throw
 * would let a broken CAS pass — the loser could throw for an unrelated reason
 * while its write had already landed. See fake-prisma.ts's file header.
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

import {
  postCreditEntry,
  postCreditEntryInTx,
  deriveCreditBalance,
  assertCreditInvariant,
} from "@/lib/credits/ledger";
import {
  CreditAccountFrozenError,
  CreditAccountNotFoundError,
  CreditAmountTooLargeError,
  CreditInvariantViolationError,
  IdempotencyPayloadMismatchError,
  InsufficientCreditsError,
  InvalidCreditEntryError,
  StaleCreditVersionError,
} from "@/lib/credits/errors";
import { MAX_CREDIT_AMOUNT } from "@/lib/credits/tx";
import { CREDIT_RATE_VERSION } from "@/lib/credits/rates";

async function seedAccount(overrides: { balanceCredits?: number; status?: "ACTIVE" | "FROZEN" } = {}) {
  return fp.client.creditAccount.create({
    data: { userId: "user_1", ...overrides },
  });
}

/** Put real credits in via the production path, so history stays consistent. */
async function seedBalance(accountId: string, credits: number, key = "seed-grant") {
  await postCreditEntry({
    creditAccountId: accountId,
    type: "GRANT",
    amountCredits: credits,
    cycleKey: "2026-07",
    idempotencyKey: key,
  });
}

beforeEach(() => {
  fp.reset();
});

describe("postCreditEntry — shape validation (fails CLOSED before any read or write)", () => {
  it("rejects a zero amount", async () => {
    const a = await seedAccount();
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type: "GRANT",
        amountCredits: 0,
        idempotencyKey: "z",
      }),
    ).rejects.toThrow(InvalidCreditEntryError);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("accepts a HALF-CREDIT amount (rate table v3 prices PREMIUM_POST at 0.5/platform)", async () => {
    // ⬅️ INVERTED 2026-08-12, not deleted. 1.5 used to be rejected because
    // credits were `Int`-only; it is now a perfectly ordinary amount (three
    // single-platform premium posts, or one at three platforms).
    const a = await seedAccount();
    const res = await postCreditEntry({
      creditAccountId: a.id,
      type: "GRANT",
      amountCredits: 1.5,
      idempotencyKey: "f",
    });
    expect(res.account.balanceCredits.toNumber()).toBe(1.5);
  });

  it("rejects an amount that is NOT a multiple of 0.5 (credits are half-credit units)", async () => {
    const a = await seedAccount();
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type: "GRANT",
        amountCredits: 1.3,
        idempotencyKey: "f2",
      }),
    ).rejects.toThrow(InvalidCreditEntryError);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it.each([
    ["GRANT", -5],
    ["TOPUP", -5],
    ["REFUND", -5],
  ] as const)("rejects a NEGATIVE %s (credit types must be positive)", async (type, amt) => {
    const a = await seedAccount();
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type,
        amountCredits: amt,
        idempotencyKey: `sign-${type}`,
      }),
    ).rejects.toThrow(InvalidCreditEntryError);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it.each([
    ["DEBIT", 5],
    ["EXPIRY", 5],
  ] as const)("rejects a POSITIVE %s (debit types must be negative)", async (type, amt) => {
    const a = await seedAccount();
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type,
        amountCredits: amt,
        idempotencyKey: `sign-${type}`,
      }),
    ).rejects.toThrow(InvalidCreditEntryError);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("requires createdById for an ADJUSTMENT (audited correction)", async () => {
    const a = await seedAccount();
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type: "ADJUSTMENT",
        amountCredits: 5,
        idempotencyKey: "adj-noauthor",
      }),
    ).rejects.toThrow(InvalidCreditEntryError);
  });

  it("rejects an absurd amount BEFORE any read/write rather than letting int4 overflow reach Postgres", async () => {
    const a = await seedAccount();
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type: "GRANT",
        amountCredits: MAX_CREDIT_AMOUNT + 1,
        idempotencyKey: "huge",
      }),
    ).rejects.toThrow(CreditAmountTooLargeError);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("rejects an unknown account", async () => {
    await expect(
      postCreditEntry({
        creditAccountId: "nope",
        type: "GRANT",
        amountCredits: 1,
        idempotencyKey: "ghost",
      }),
    ).rejects.toThrow(CreditAccountNotFoundError);
  });
});

describe("postCreditEntry — the happy path writes an append-only entry and updates the cache atomically", () => {
  it("applies a GRANT: balance, lifetime rollup, version bump, and a snapshotted entry", async () => {
    const a = await seedAccount();
    const res = await postCreditEntry({
      creditAccountId: a.id,
      type: "GRANT",
      amountCredits: 30,
      cycleKey: "2026-07",
      idempotencyKey: "g1",
    });

    expect(res.duplicate).toBe(false);
    expect(res.account.balanceCredits.toNumber()).toBe(30);
    expect(res.account.lifetimeGrantedCredits.toNumber()).toBe(30);
    expect(res.account.version).toBe(1);
    expect(res.entry.balanceAfterCredits.toNumber()).toBe(30);
    expect(res.entry.amountCredits.toNumber()).toBe(30);
    // userId is SERVER-DERIVED from the account, never caller-supplied.
    expect(res.entry.userId).toBe("user_1");
  });

  it("stamps the CURRENT rate-table version on every entry when none is supplied", async () => {
    const a = await seedAccount();
    const res = await postCreditEntry({
      creditAccountId: a.id,
      type: "GRANT",
      amountCredits: 5,
      idempotencyKey: "rv",
    });
    // ⬅️ 2026-08-12: the current version is 3 (per-platform PREMIUM_POST
    // pricing appended a table; v1 and v2 stay registered so their rows keep
    // repricing). Read from the constant so the NEXT version bump does not
    // need this line edited — what is being pinned is "the CURRENT version is
    // stamped", not the number.
    expect(res.entry.rateVersion).toBe(CREDIT_RATE_VERSION);
    expect(res.entry.rateVersion).toBe(3);
  });

  it("a DEBIT decrements the balance and accumulates lifetimeSpentCredits", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    const res = await postCreditEntry({
      creditAccountId: a.id,
      type: "DEBIT",
      amountCredits: -4,
      action: "EDIT",
      unitCount: 1,
      refType: "EDIT_JOB",
      refId: "job_1",
      idempotencyKey: "d1",
    });
    expect(res.account.balanceCredits.toNumber()).toBe(6);
    expect(res.account.lifetimeSpentCredits.toNumber()).toBe(4);
  });

  it("chains balanceAfterCredits across entries (one bucket, so a row-by-row replay is valid)", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    await postCreditEntry({
      creditAccountId: a.id,
      type: "DEBIT",
      amountCredits: -1,
      idempotencyKey: "c1",
    });
    await postCreditEntry({
      creditAccountId: a.id,
      type: "TOPUP",
      amountCredits: 5,
      idempotencyKey: "c2",
    });
    const rows = [...fp.ledgerEntries.values()].sort(
      (x, y) => x.createdAt.getTime() - y.createdAt.getTime(),
    );
    expect(rows.map((r) => r.balanceAfterCredits)).toEqual([10, 9, 14]);
  });

  it("NEVER mutates an existing entry to change a balance — a correction is a NEW compensating row", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    const before = [...fp.ledgerEntries.values()].map((r) => ({ ...r }));

    await postCreditEntry({
      creditAccountId: a.id,
      type: "ADJUSTMENT",
      amountCredits: -3,
      createdById: "admin_1",
      idempotencyKey: "fix",
    });

    // Every pre-existing row is byte-identical; the correction ADDED a row.
    for (const old of before) {
      expect(fp.ledgerEntries.get(old.id)).toEqual(old);
    }
    expect(fp.ledgerEntries.size).toBe(before.length + 1);
  });
});

describe("postCreditEntry — idempotency (a retry must charge exactly once)", () => {
  it("a replayed idempotencyKey returns the ORIGINAL entry and mutates nothing", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    const first = await postCreditEntry({
      creditAccountId: a.id,
      type: "DEBIT",
      amountCredits: -4,
      idempotencyKey: "same-key",
    });
    const versionAfterFirst = first.account.version;

    const second = await postCreditEntry({
      creditAccountId: a.id,
      type: "DEBIT",
      amountCredits: -4,
      idempotencyKey: "same-key",
    });

    expect(second.duplicate).toBe(true);
    expect(second.entry.id).toBe(first.entry.id);
    // Charged ONCE: balance unchanged, no new row, version not bumped again.
    expect(second.account.balanceCredits.toNumber()).toBe(6);
    expect(second.account.version).toBe(versionAfterFirst);
    expect(fp.ledgerEntries.size).toBe(2); // seed + the single debit
  });

  it("refuses to silently ack a replay whose PAYLOAD differs (not a true retry)", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 50);
    await postCreditEntry({
      creditAccountId: a.id,
      type: "DEBIT",
      amountCredits: -4,
      idempotencyKey: "k",
    });
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type: "DEBIT",
        amountCredits: -40, // different amount, same key
        idempotencyKey: "k",
      }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);
  });

  it("refuses a key already used by a DIFFERENT account", async () => {
    const a = await seedAccount();
    const b = await fp.client.creditAccount.create({ data: { userId: "user_2" } });
    await seedBalance(a.id, 10, "shared");
    await expect(
      postCreditEntry({
        creditAccountId: b.id,
        type: "GRANT",
        amountCredits: 10,
        cycleKey: "2026-07",
        idempotencyKey: "shared",
      }),
    ).rejects.toThrow(InvalidCreditEntryError);
  });
});

describe("postCreditEntry — no overdraft, ever", () => {
  it("refuses a DEBIT that would take the balance below zero and writes NOTHING", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 3);
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type: "DEBIT",
        amountCredits: -4,
        idempotencyKey: "over",
      }),
    ).rejects.toThrow(InsufficientCreditsError);

    const acct = await fp.client.creditAccount.findUnique({ where: { id: a.id } });
    expect(acct!.balanceCredits.toNumber()).toBe(3);
    expect(fp.ledgerEntries.size).toBe(1); // the seed grant only
  });

  it("a debit at EXACTLY the balance SUCCEEDS and lands on zero", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 4);
    const res = await postCreditEntry({
      creditAccountId: a.id,
      type: "DEBIT",
      amountCredits: -4,
      idempotencyKey: "exact",
    });
    expect(res.account.balanceCredits.toNumber()).toBe(0);
  });

  it("ONE credit beyond the balance FAILS", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 4);
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type: "DEBIT",
        amountCredits: -5,
        idempotencyKey: "one-over",
      }),
    ).rejects.toThrow(InsufficientCreditsError);
    const acct = await fp.client.creditAccount.findUnique({ where: { id: a.id } });
    expect(acct!.balanceCredits.toNumber()).toBe(4);
  });
});

describe("postCreditEntry — a FROZEN account", () => {
  it("refuses a DEBIT against a frozen account", async () => {
    const a = await seedAccount({ status: "FROZEN", balanceCredits: 100 });
    await expect(
      postCreditEntry({
        creditAccountId: a.id,
        type: "DEBIT",
        amountCredits: -1,
        idempotencyKey: "frozen-debit",
      }),
    ).rejects.toThrow(CreditAccountFrozenError);
  });

  it("still allows an audited ADJUSTMENT so an operator can un-wedge the account", async () => {
    const a = await seedAccount({ status: "FROZEN" });
    const res = await postCreditEntry({
      creditAccountId: a.id,
      type: "ADJUSTMENT",
      amountCredits: 10,
      createdById: "admin_1",
      idempotencyKey: "unwedge",
    });
    expect(res.account.balanceCredits.toNumber()).toBe(10);
  });
});

describe("concurrency — the version CAS actually holds (concurrent debits cannot oversell)", () => {
  it("takes the per-account advisory lock as the FIRST statement, before the read it protects", async () => {
    const a = await seedAccount();
    fp.setLockEnforcement(true);
    await postCreditEntry({
      creditAccountId: a.id,
      type: "GRANT",
      amountCredits: 5,
      idempotencyKey: "lock-order",
    });
    expect(fp.txLockScopes.at(-1)?.[0]).toBe(`credit-account:${a.id}`);
  });

  it("uses an interactive prisma.$transaction, not a bare call", async () => {
    const a = await seedAccount();
    const spy = vi.spyOn(fp.client, "$transaction");
    await postCreditEntry({
      creditAccountId: a.id,
      type: "GRANT",
      amountCredits: 1,
      idempotencyKey: "tx",
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(typeof spy.mock.calls[0][0]).toBe("function");
    spy.mockRestore();
  });

  it("TWO CONCURRENT DEBITS THAT WOULD TOGETHER OVERSELL: the loser's CAS matches 0 rows, it writes nothing, and the balance never goes negative", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 5);

    // A genuine interleaving, not a canned return value: hook the FIRST account
    // read inside call A and run call B to completion before A's guarded write.
    // B commits and bumps `version` out from under A. Both debits are 4 credits
    // against a balance of 5 — if the CAS did not hold, the balance would end at
    // -3 (an overdraft) and BOTH entries would exist.
    let hooked = false;
    const originalFindUnique = fp.client.creditAccount.findUnique;
    fp.client.creditAccount.findUnique = (async (
      args: Parameters<typeof originalFindUnique>[0],
    ) => {
      const result = await originalFindUnique(args);
      if (!hooked && args.where.id === a.id) {
        hooked = true;
        await postCreditEntryInTx(fp.tx, {
          creditAccountId: a.id,
          type: "DEBIT",
          amountCredits: -4,
          idempotencyKey: "racer-B",
        });
      }
      return result;
    }) as typeof originalFindUnique;

    await expect(
      postCreditEntryInTx(fp.tx, {
        creditAccountId: a.id,
        type: "DEBIT",
        amountCredits: -4,
        idempotencyKey: "racer-A",
      }),
    ).rejects.toThrow(StaleCreditVersionError);

    fp.client.creditAccount.findUnique = originalFindUnique;

    // THE LOAD-BEARING ASSERTIONS: exactly ONE debit landed, and the balance is
    // B's result — never oversold, never negative.
    const acct = await fp.client.creditAccount.findUnique({ where: { id: a.id } });
    expect(acct!.balanceCredits.toNumber()).toBe(1);
    expect(acct!.balanceCredits.toNumber()).toBeGreaterThanOrEqual(0);
    expect(fp.ledgerEntries.size).toBe(2); // seed grant + racer-B ONLY
    expect([...fp.ledgerEntries.values()].some((e) => e.idempotencyKey === "racer-A")).toBe(false);
  });

  it("A CONCURRENT FREEZE CANNOT BE RACED PAST: an operator freezing the account mid-write makes the CAS match 0 rows", async () => {
    // This covers the `status` half of the CAS predicate specifically. Without
    // it, the mutation harness showed the whole suite stayed GREEN when
    // `status: account.status` was deleted from the WHERE clause — i.e. that
    // guard was real but entirely untested. The scenario: an operator freezes a
    // suspected-abusive account at the exact moment a debit is in flight. The
    // debit read the account while it was still ACTIVE, so its own FROZEN check
    // (which runs on the pre-image) passes; only the CAS can catch the change.
    const a = await seedAccount();
    await seedBalance(a.id, 100);

    let hooked = false;
    const originalFindUnique = fp.client.creditAccount.findUnique;
    fp.client.creditAccount.findUnique = (async (
      args: Parameters<typeof originalFindUnique>[0],
    ) => {
      const result = await originalFindUnique(args);
      if (!hooked && args.where.id === a.id) {
        hooked = true;
        // The operator's freeze commits between this writer's read and its write.
        fp.accounts.get(a.id)!.status = "FROZEN";
      }
      return result;
    }) as typeof originalFindUnique;

    await expect(
      postCreditEntryInTx(fp.tx, {
        creditAccountId: a.id,
        type: "DEBIT",
        amountCredits: -10,
        idempotencyKey: "raced-by-freeze",
      }),
    ).rejects.toThrow(StaleCreditVersionError);

    fp.client.creditAccount.findUnique = originalFindUnique;

    // Nothing was spent against the now-frozen account.
    const acct = await fp.client.creditAccount.findUnique({ where: { id: a.id } });
    expect(acct!.balanceCredits.toNumber()).toBe(100);
    expect([...fp.ledgerEntries.values()].some((e) => e.idempotencyKey === "raced-by-freeze")).toBe(
      false,
    );
  });
});

describe("reconciliation — the cached balance must stay derivable from the entries", () => {
  it("derives the balance as the plain signed SUM of every entry", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    await postCreditEntry({
      creditAccountId: a.id,
      type: "DEBIT",
      amountCredits: -4,
      idempotencyKey: "r1",
    });
    await postCreditEntry({
      creditAccountId: a.id,
      type: "TOPUP",
      amountCredits: 7,
      idempotencyKey: "r2",
    });

    const derived = await deriveCreditBalance(a.id);
    expect(derived.balanceCredits).toBe(13);
    const acct = await fp.client.creditAccount.findUnique({ where: { id: a.id } });
    expect(derived.balanceCredits).toBe(acct!.balanceCredits.toNumber());
  });

  it("assertCreditInvariant passes on a healthy account and returns the derived figures", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    const derived = await assertCreditInvariant(a.id);
    expect(derived.balanceCredits).toBe(10);
    expect(derived.lifetimeGrantedCredits).toBe(10);
  });

  it("CATCHES A DELIBERATELY CORRUPTED CACHED BALANCE (the whole point of the check)", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);

    // Reach past the ledger writer and corrupt the cache directly — exactly
    // what a rogue path, a bad manual UPDATE, or a lost transaction would do.
    fp.accounts.get(a.id)!.balanceCredits = 999;

    await expect(assertCreditInvariant(a.id)).rejects.toThrow(CreditInvariantViolationError);
  });

  it("catches drift in the lifetimeGranted rollup even when the balance itself still agrees", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    // Balance still equals the entry sum — only the rollup is wrong. A check
    // that compared ONLY the balance would miss this entirely.
    fp.accounts.get(a.id)!.lifetimeGrantedCredits = 4242;
    await expect(assertCreditInvariant(a.id)).rejects.toThrow(CreditInvariantViolationError);
  });

  it("catches drift in the lifetimeSpent rollup even when the balance still agrees", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    await postCreditEntry({
      creditAccountId: a.id,
      type: "DEBIT",
      amountCredits: -4,
      idempotencyKey: "sp",
    });
    fp.accounts.get(a.id)!.lifetimeSpentCredits = 999;
    await expect(assertCreditInvariant(a.id)).rejects.toThrow(CreditInvariantViolationError);
  });

  it("stays reconciled ACROSS a cycle boundary, because expiry is a real negative entry and never a direct write to the cache", async () => {
    const a = await seedAccount();
    await seedBalance(a.id, 10);
    await postCreditEntry({
      creditAccountId: a.id,
      type: "EXPIRY",
      amountCredits: -10,
      cycleKey: "2026-07",
      idempotencyKey: "x1",
    });
    await postCreditEntry({
      creditAccountId: a.id,
      type: "GRANT",
      amountCredits: 20,
      cycleKey: "2026-08",
      idempotencyKey: "g2",
    });
    const derived = await assertCreditInvariant(a.id);
    expect(derived.balanceCredits).toBe(20);
  });

  it("an account with NO entries reconciles at zero (aggregate returns null, not 0)", async () => {
    const a = await seedAccount();
    const derived = await assertCreditInvariant(a.id);
    expect(derived.balanceCredits).toBe(0);
  });
});
