// FIRST import: bind the test DB URL before any @/lib import constructs prisma.
import "./wise-env";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { makeTestPrisma, truncate } from "./db";
import { createBrandUser } from "./fixtures";
import { acquireWiseBrandSpendLock } from "@/lib/payout/wise-brand-lock";

/**
 * Wise wave-1 integration test — PER-BRAND SPEND ADVISORY LOCK (real Postgres).
 *
 * Spec §7.4 (wise-batch-concurrency / cross-process reservation) + gap G5: the
 * per-brand `pg_advisory_xact_lock` in `lib/payout/wise-brand-lock.ts` is the ONLY
 * cross-process guard that serialises every Wise SPEND DECISION for a brand, so a
 * second cycle (or a manual Pay-Now racing the automatic batch) cannot pass the SAME
 * balance snapshot twice. A transaction-scoped advisory lock lives on a specific
 * SESSION and is only observable across DISTINCT connections — a single-connection
 * unit mock structurally cannot reproduce it. This suite uses TWO separate
 * PrismaClient instances (two pools → two connections) so the contention is real.
 *
 * Proven here:
 *   1. At most one holder: while client A holds the lock for a brand inside an open
 *      txn, client B's acquire for the SAME brand BLOCKS (a 500ms probe times out).
 *   2. Release works: when A commits, B's blocked acquire completes.
 *   3. Different brands don't contend: A holding brand X never blocks B on brand Y.
 *   4. Load-bearing: the block in (1) is caused by the LOCK — an A that holds an open
 *      txn WITHOUT taking the lock does NOT block B (the same-brand contention vanishes).
 */

const clientA = makeTestPrisma();
const clientB = makeTestPrisma();
const TABLES = ["User"] as const;

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (v: T) => void;
} {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A 500ms probe: proves whether a promise stays PENDING (blocked) vs resolves. */
function probe(p: Promise<unknown>, ms = 500): Promise<"resolved" | "timeout"> {
  const timer = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms));
  return Promise.race([p.then(() => "resolved" as const), timer]);
}

/**
 * Open an interactive txn on `client`, acquire the per-brand lock, then PARK inside
 * the txn (holding the lock) until `release()` is called. Returns the acquired signal
 * plus the release handle + the txn's completion promise.
 */
function holdBrandLock(
  client: ReturnType<typeof makeTestPrisma>,
  brandId: string,
  opts: { useLock: boolean } = { useLock: true },
) {
  const acquired = createDeferred();
  const release = createDeferred();
  const done = client.$transaction(
    async (tx) => {
      if (opts.useLock) {
        await acquireWiseBrandSpendLock(tx, brandId);
      } else {
        // Hold an OPEN txn WITHOUT taking the lock (a trivial read) — the control.
        await tx.$executeRaw`SELECT 1`;
      }
      acquired.resolve();
      await release.promise;
    },
    { timeout: 30_000, maxWait: 15_000 },
  );
  return { acquired: acquired.promise, release: () => release.resolve(), done };
}

/** Acquire the per-brand lock in a short txn that commits immediately (releasing it). */
function acquireOnce(
  client: ReturnType<typeof makeTestPrisma>,
  brandId: string,
): Promise<void> {
  return client.$transaction(
    async (tx) => {
      await acquireWiseBrandSpendLock(tx, brandId);
    },
    { timeout: 30_000, maxWait: 15_000 },
  );
}

describe("wise per-brand spend advisory lock (real Postgres)", () => {
  let brandX = "";
  let brandY = "";

  beforeAll(async () => {
    await truncate(clientA, TABLES);
  });

  afterAll(async () => {
    await truncate(clientA, TABLES);
    await clientA.$disconnect();
    await clientB.$disconnect();
  });

  beforeEach(async () => {
    await truncate(clientA, TABLES);
    brandX = (await createBrandUser(clientA)).id;
    brandY = (await createBrandUser(clientA)).id;
    // Warm client B's pool so the 500ms probes below measure LOCK acquisition, not a
    // one-time cold TCP+auth handshake (which could otherwise falsely time out on a
    // slow CI runner in the "resolves fast" cases).
    await clientB.$queryRaw`SELECT 1`;
  });

  it("at most one holder: B blocks while A holds the SAME brand's lock, then acquires once A releases", async () => {
    const holder = holdBrandLock(clientA, brandX);
    await holder.acquired; // A now holds brandX's lock inside an open txn

    let bAcquired = false;
    const bAcquire = acquireOnce(clientB, brandX).then(() => {
      bAcquired = true;
    });

    // While A holds it, B's acquire for the same brand must NOT complete.
    expect(await probe(bAcquire)).toBe("timeout");
    expect(bAcquired).toBe(false);

    // Release A → its txn commits → the xact lock frees → B unblocks.
    holder.release();
    await holder.done;
    await bAcquire;
    expect(bAcquired).toBe(true);
  });

  it("different brands don't contend: A holding brand X never blocks B on brand Y", async () => {
    const holder = holdBrandLock(clientA, brandX);
    await holder.acquired;

    // B locks a DIFFERENT brand — a different lock key → no contention → immediate.
    const bAcquire = acquireOnce(clientB, brandY);
    expect(await probe(bAcquire)).toBe("resolved");

    holder.release();
    await holder.done;
    await bAcquire;
  });

  it("LOAD-BEARING: without the lock, A holding an open txn does NOT block B (contention comes from the lock)", async () => {
    // Control: A parks in an open txn but never takes the advisory lock.
    const control = holdBrandLock(clientA, brandX, { useLock: false });
    await control.acquired;
    const bUnlocked = acquireOnce(clientB, brandX);
    // B acquires the real lock immediately — nothing holds it.
    expect(await probe(bUnlocked)).toBe("resolved");
    control.release();
    await control.done;
    await bUnlocked;

    // Contrast: A DOES take the lock → B on the same brand blocks (the guarantee).
    const holder = holdBrandLock(clientA, brandX, { useLock: true });
    await holder.acquired;
    const bLocked = acquireOnce(clientB, brandX);
    expect(await probe(bLocked)).toBe("timeout");
    holder.release();
    await holder.done;
    await bLocked;
  });
});
