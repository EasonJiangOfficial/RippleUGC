import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeTestPrisma, truncate } from "./db";
import { createBrandUser } from "./fixtures";
import { acquireEscrowAccountLock } from "@/lib/escrow/tx";

/**
 * Unit 2, the half a fake CANNOT prove — `acquireEscrowAccountLock` genuinely
 * SERIALIZES two concurrent transactions on REAL Postgres.
 *
 * `lib/escrow/__tests__/advisory-lock.test.ts` proves the lock is requested,
 * with the right key, in the right order, and that an unlocked bucket write
 * fails loudly. None of that is serialization: the in-memory fake is
 * single-threaded, so there is nothing for a lock to block on and no way for
 * an in-process test to tell a real lock from a no-op that returns 0.
 *
 * This file closes that gap the same way
 * `pay-cycle-advisory-lock.integration.test.ts` does for the boundary lock —
 * by exhibiting the LOST UPDATE the lock exists to prevent, and then showing
 * it disappear:
 *
 *   WITHOUT the lock, under READ COMMITTED, two writers both read the same
 *   `availableCents` and one increment is LOST (start + 1).
 *   WITH `acquireEscrowAccountLock` as the first statement, Postgres makes the
 *   loser block until the winner commits, so both land (start + 2).
 *
 * The gap between 1 and 2 IS the guarantee. It is exactly the count-and-write
 * shape every escrow bucket mutation uses (`postLedgerEntryInTx` reads the
 * account, computes `balanceAfterCents`, then writes both), which is why a
 * lost update here means a ledger entry whose recorded balance never happened.
 *
 * Runs ONLY under `vitest run --config vitest.integration.config.ts`
 * (npm run test:integration:pg) against the disposable docker-compose / CI
 * Postgres — never the default unit suite, never a real database.
 */

const prisma = makeTestPrisma();
const TABLES = ["EscrowLedgerEntry", "EscrowReservation", "EscrowAccount", "User"] as const;

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A rendezvous barrier: every participant blocks until `parties` have arrived. */
function createBarrier(parties: number): () => Promise<void> {
  let arrived = 0;
  const gate = createDeferred();
  return () => {
    arrived += 1;
    if (arrived >= parties) gate.resolve();
    return gate.promise;
  };
}

/**
 * The canonical escrow count-and-write: read the account's bucket, then write
 * a value derived from what was read. Structurally identical to
 * `postLedgerEntryInTx`'s balance computation.
 */
async function incrementAvailable(
  escrowAccountId: string,
  opts: { useLock: boolean; barrier?: () => Promise<void> },
): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      if (opts.useLock) {
        // FIRST statement inside the tx, exactly as lib/escrow/tx.ts requires.
        await acquireEscrowAccountLock(tx, escrowAccountId);
      }
      const row = await tx.escrowAccount.findUniqueOrThrow({
        where: { id: escrowAccountId },
        select: { availableCents: true },
      });
      // In the no-lock case, hold here until BOTH writers have read the same
      // value — a deterministic reproduction of the lost-update interleave.
      if (opts.barrier) await opts.barrier();
      await tx.escrowAccount.update({
        where: { id: escrowAccountId },
        data: { availableCents: row.availableCents + 1 },
      });
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
}

async function readAvailable(escrowAccountId: string): Promise<number> {
  const row = await prisma.escrowAccount.findUniqueOrThrow({
    where: { id: escrowAccountId },
    select: { availableCents: true },
  });
  return row.availableCents;
}

async function createEscrowAccount(brandId: string): Promise<string> {
  const account = await prisma.escrowAccount.create({
    data: { brandId, availableCents: 0 },
  });
  return account.id;
}

describe("escrow-account advisory lock serialization (real Postgres)", () => {
  let brandId = "";

  beforeAll(async () => {
    await truncate(prisma, TABLES);
  });

  afterAll(async () => {
    await truncate(prisma, TABLES);
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await truncate(prisma, TABLES);
    const brand = await createBrandUser(prisma);
    brandId = brand.id;
  });

  it("WITHOUT the lock: two concurrent count-and-writes LOSE one increment (start+1, not start+2)", async () => {
    const accountId = await createEscrowAccount(brandId);
    expect(await readAvailable(accountId)).toBe(0);

    const barrier = createBarrier(2);
    await Promise.all([
      incrementAvailable(accountId, { useLock: false, barrier }),
      incrementAvailable(accountId, { useLock: false, barrier }),
    ]);

    // The hazard: two +1s collapse into one. On the ledger this is a
    // balanceAfterCents that never actually existed.
    expect(await readAvailable(accountId)).toBe(1);
  });

  it("WITH acquireEscrowAccountLock: the same two writers serialize → both increments land (start+2)", async () => {
    const accountId = await createEscrowAccount(brandId);
    expect(await readAvailable(accountId)).toBe(0);

    // No barrier — the advisory lock itself provides the serialization.
    await Promise.all([
      incrementAvailable(accountId, { useLock: true }),
      incrementAvailable(accountId, { useLock: true }),
    ]);

    expect(await readAvailable(accountId)).toBe(2);
  });

  it("the lock changes the outcome (1 without vs 2 with) — the guarantee is load-bearing", async () => {
    const unlocked = await createEscrowAccount(brandId);
    const otherBrand = await createBrandUser(prisma);
    const locked = await createEscrowAccount(otherBrand.id);

    const barrier = createBarrier(2);
    await Promise.all([
      incrementAvailable(unlocked, { useLock: false, barrier }),
      incrementAvailable(unlocked, { useLock: false, barrier }),
    ]);
    await Promise.all([
      incrementAvailable(locked, { useLock: true }),
      incrementAvailable(locked, { useLock: true }),
    ]);

    const unlockedFinal = await readAvailable(unlocked);
    const lockedFinal = await readAvailable(locked);
    expect(unlockedFinal).toBe(1);
    expect(lockedFinal).toBe(2);
    expect(unlockedFinal).not.toBe(lockedFinal);
  });

  it("the lock is keyed PER ACCOUNT — two different accounts do NOT block each other", async () => {
    // Guards against the opposite failure: a lock keyed on a constant (or on
    // something too coarse) would serialize unrelated brands and turn every
    // escrow write into a global bottleneck. Both writers hold their own lock
    // simultaneously and must still both complete — if the key were shared,
    // this barrier would deadlock and the test would time out.
    const otherBrand = await createBrandUser(prisma);
    const accountA = await createEscrowAccount(brandId);
    const accountB = await createEscrowAccount(otherBrand.id);

    const barrier = createBarrier(2);
    const holdLockThenWrite = (accountId: string) =>
      prisma.$transaction(
        async (tx) => {
          await acquireEscrowAccountLock(tx, accountId);
          // Both transactions sit here holding DIFFERENT advisory locks.
          await barrier();
          await tx.escrowAccount.update({
            where: { id: accountId },
            data: { availableCents: 42 },
          });
        },
        { timeout: 20_000, maxWait: 15_000 },
      );

    await Promise.all([holdLockThenWrite(accountA), holdLockThenWrite(accountB)]);

    expect(await readAvailable(accountA)).toBe(42);
    expect(await readAvailable(accountB)).toBe(42);
  });
});
