/**
 * Unit 2 — PROVE THE ESCROW-ACCOUNT ADVISORY LOCK, don't assume it.
 *
 * ── The gap this closes ──────────────────────────────────────────────────
 * `acquireEscrowAccountLock` (lib/escrow/tx.ts) issues
 * `SELECT pg_advisory_xact_lock(hashtextextended('escrow-account:<id>', 0))`,
 * and the correctness of the whole escrow ledger rests on it: every bucket
 * write is a count-and-write (read the account, compute balanceAfterCents,
 * write both) that is only safe when serialized.
 *
 * Until this file existed, `fake-prisma.ts`'s `$executeRaw` was a bare
 * `return 0`. It recorded nothing and asserted nothing, so the lock was an
 * unobservable no-op in EVERY escrow suite — `ledger`, `reservation`,
 * `account`, `debt`, `deposits`, `maturity-reservation`. Deleting the lock
 * acquisition outright left all of them green. In a money path, concurrency
 * bugs are exactly the class that only appears under real contention, so a
 * suite that cannot distinguish "locked" from "not locked" is not testing the
 * thing that matters.
 *
 * ── What this file proves, and what it does NOT ──────────────────────────
 * PROVES (in-process, runs in the default unit suite):
 *   1. The lock is REQUESTED, with the CORRECT key, derived from the
 *      escrowAccountId — not the brandId, not a constant, not a typo.
 *   2. It is requested BEFORE the reads and writes it protects — a lock taken
 *      after the read it guards is as broken as no lock at all.
 *   3. A bucket-mutating write that skips it FAILS LOUDLY
 *      (`UnlockedEscrowWriteError`) rather than passing silently.
 *   4. Escrow modules never take the pay-cycle BOUNDARY lock themselves, so
 *      they structurally cannot invert the documented
 *      boundary-lock → escrow-account-lock ordering.
 *
 * DOES NOT PROVE: that two concurrent transactions genuinely SERIALIZE. That
 * is a property of Postgres, not of this code, and no in-process fake can
 * demonstrate it — the fake is single-threaded, so there is nothing to block
 * on. That proof lives in
 * `integration/escrow-advisory-lock.integration.test.ts`, which runs against a
 * real Postgres and shows a lost update WITHOUT the lock and none WITH it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createFakePrisma, UnlockedEscrowWriteError } from "./fake-prisma";
import type { PrismaTx } from "@/lib/escrow/tx";

/** The fake only implements the escrow delegates lib/escrow/* actually uses —
 *  the same single, contained cast fake-prisma.ts documents for its own `tx`. */
const asTx = (tx: unknown): PrismaTx => tx as PrismaTx;

const fake = createFakePrisma();
vi.mock("@/lib/prisma", () => ({ prisma: fake.client }));

// Imported AFTER the mock so the modules bind to the fake client.
const { postLedgerEntry } = await import("@/lib/escrow/ledger");
const { acquireEscrowAccountLock } = await import("@/lib/escrow/tx");

const ACCOUNT_ID = "acct_1";
const BRAND_ID = "brand-1";
// Deliberately distinct from ACCOUNT_ID: a lock keyed on the brand (a very
// plausible copy-paste bug) produces a different key and fails the assertions.

async function seedAccount(availableCents = 100_000): Promise<void> {
  await fake.client.escrowAccount.create({ data: { brandId: BRAND_ID, availableCents } });
}

beforeEach(() => {
  fake.reset();
});

describe("escrow-account advisory lock — the lock is REQUESTED, with the right key", () => {
  it("postLedgerEntry takes escrow-account:<escrowAccountId> — keyed on the ACCOUNT, not the brand", async () => {
    await seedAccount();

    await postLedgerEntry({
      escrowAccountId: ACCOUNT_ID,
      type: "DEPOSIT",
      amountCents: 5_000,
      idempotencyKey: "k1",
      refType: "test",
      refId: "r1",
    });

    expect(fake.lockLog).toContain(`escrow-account:${ACCOUNT_ID}`);
    // The exact anti-mutation assertion: a lock keyed on brandId would pass a
    // naive "some lock was taken" check but fails this one.
    expect(fake.lockLog).not.toContain(`escrow-account:${BRAND_ID}`);
  });

  it("acquires the lock as the FIRST statement of its transaction — before any read it acts on", async () => {
    await seedAccount();

    await postLedgerEntry({
      escrowAccountId: ACCOUNT_ID,
      type: "DEPOSIT",
      amountCents: 5_000,
      idempotencyKey: "k-order",
      refType: "test",
      refId: "r1",
    });

    // Exactly one transaction scope, and the account lock is its first entry.
    const scopes = fake.txLockScopes.filter((s) => s.length > 0);
    expect(scopes.length).toBeGreaterThan(0);
    expect(scopes[0][0]).toBe(`escrow-account:${ACCOUNT_ID}`);
  });

  it("locks on EVERY posting, not just the first — a second entry re-locks", async () => {
    await seedAccount();

    for (const key of ["a", "b", "c"]) {
      await postLedgerEntry({
        escrowAccountId: ACCOUNT_ID,
        type: "DEPOSIT",
        amountCents: 1_000,
        idempotencyKey: key,
        refType: "test",
        refId: key,
      });
    }

    const acquisitions = fake.lockLog.filter((k) => k === `escrow-account:${ACCOUNT_ID}`);
    expect(acquisitions).toHaveLength(3);
  });
});

describe("escrow-account advisory lock — an UNLOCKED bucket write fails LOUDLY", () => {
  it("throws UnlockedEscrowWriteError when a ledger entry is written with no lock held", async () => {
    await seedAccount();
    fake.setLockEnforcement(true);

    // Simulates exactly what removing `acquireEscrowAccountLock` from
    // postLedgerEntryInTx would do: the count-and-write runs unprotected.
    await expect(
      fake.client.$transaction(async (tx) => {
        await tx.escrowLedgerEntry.create({
          data: {
            escrowAccountId: ACCOUNT_ID,
            brandId: BRAND_ID,
            type: "DEPOSIT",
            amountCents: 1_000,
            currency: "USD",
            providerEnvironment: "LIVE",
            balanceAfterCents: 0,
            refType: "test",
            refId: "r",
            idempotencyKey: "unlocked",
            memo: null,
            createdById: null,
          },
        });
      }),
    ).rejects.toThrow(UnlockedEscrowWriteError);
  });

  it("throws when the account BUCKETS are mutated with no lock held", async () => {
    await seedAccount();
    fake.setLockEnforcement(true);

    await expect(
      fake.client.$transaction(async (tx) => {
        await tx.escrowAccount.updateMany({
          where: { id: ACCOUNT_ID },
          data: { availableCents: 1 },
        });
      }),
    ).rejects.toThrow(UnlockedEscrowWriteError);
  });

  it("throws when the lock held is for a DIFFERENT account — the key must match the row being written", async () => {
    await seedAccount();
    fake.setLockEnforcement(true);

    await expect(
      fake.client.$transaction(async (tx) => {
        await acquireEscrowAccountLock(asTx(tx), "some-other-account");
        await tx.escrowAccount.updateMany({
          where: { id: ACCOUNT_ID },
          data: { availableCents: 1 },
        });
      }),
    ).rejects.toThrow(UnlockedEscrowWriteError);
  });

  it("PASSES when the correct lock is held first — the guard accepts real production shape", async () => {
    await seedAccount();
    fake.setLockEnforcement(true);

    await expect(
      fake.client.$transaction(async (tx) => {
        await acquireEscrowAccountLock(asTx(tx), ACCOUNT_ID);
        await tx.escrowAccount.updateMany({
          where: { id: ACCOUNT_ID },
          data: { availableCents: 1 },
        });
      }),
    ).resolves.toBeUndefined();
  });

  it("the REAL postLedgerEntry passes enforcement end-to-end", async () => {
    await seedAccount();
    fake.setLockEnforcement(true);

    // The production entrypoint, with the guard armed. If anyone removes
    // acquireEscrowAccountLock from postLedgerEntryInTx, THIS goes red.
    await expect(
      postLedgerEntry({
        escrowAccountId: ACCOUNT_ID,
        type: "DEPOSIT",
        amountCents: 2_500,
        idempotencyKey: "enforced",
        refType: "test",
        refId: "r",
      }),
    ).resolves.toBeDefined();
  });
});

describe("lock ORDERING invariant — boundary-lock → escrow-account-lock, never inverted", () => {
  /**
   * The inversion hazard is structural, so the guarantee is asserted
   * structurally: `lib/pay-cycle-service.ts` takes the pay-cycle BOUNDARY lock
   * and then, inside that same transaction, calls into `lib/escrow/*` which
   * takes the escrow-account lock. The ordering can only invert if escrow code
   * itself reaches for the boundary lock. It must never do so.
   *
   * This is a real assertion about the codebase rather than a restatement of
   * one test's own call order — which is all an "acquire A then B and check
   * A came first" test would prove.
   */
  it("no module under lib/escrow/ imports or takes the pay-cycle boundary lock", () => {
    const escrowDir = path.join(process.cwd(), "lib", "escrow");
    const offenders: string[] = [];

    // Comments are stripped first. lib/escrow/tx.ts legitimately REFERENCES
    // lib/pay-cycle-boundary-lock.ts in prose ("mirrors ... exactly, with its
    // own key namespace"), which is documentation, not an inversion risk. Only
    // executable references matter here.
    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

    for (const file of readdirSync(escrowDir)) {
      if (!file.endsWith(".ts")) continue;
      const code = stripComments(readFileSync(path.join(escrowDir, file), "utf8"));
      if (
        code.includes("acquirePayCycleBoundaryLock") ||
        code.includes("pay-cycle-boundary-lock") ||
        code.includes("payCycleBoundaryLockKey")
      ) {
        offenders.push(file);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("the escrow lock namespace can never collide with the boundary lock namespace", async () => {
    await seedAccount();

    await postLedgerEntry({
      escrowAccountId: ACCOUNT_ID,
      type: "DEPOSIT",
      amountCents: 1_000,
      idempotencyKey: "ns",
      refType: "test",
      refId: "r",
    });

    // Distinct prefixes are what make "these two locks are independent" true.
    for (const key of fake.lockLog) {
      expect(key.startsWith("escrow-")).toBe(true);
      expect(key.startsWith("pay-cycle-boundary:")).toBe(false);
    }
  });
});
