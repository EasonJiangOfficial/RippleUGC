/**
 * lib/ultra/__tests__/slot-serialization.adversarial.test.ts — Inc 9 (S.bug0).
 *
 * Proves `createManagedUltraPost` serializes per-VA slot selection so two
 * concurrent creates for the SAME VA can never land on the same grid slot, and
 * that the partial-unique-index P2002 backstop triggers a re-snap retry.
 *
 * The scheduler (`@/lib/va/schedule`), the context loader
 * (`loadUltraSnapContext`), and the advisory-lock helper
 * (`acquireVaSlotLockForCreator`) are ALL REAL — only Prisma is a hand-rolled
 * in-memory fake that HONORS the advisory lock: `pg_advisory_xact_lock` is an
 * async mutex acquired inside a tx via `$executeRaw` and released when that tx's
 * callback settles. So the 2nd waiter's placed-pool read genuinely reflects the
 * 1st's committed row — reproducing the real Postgres serialization.
 */
import { describe, it, expect, vi } from "vitest";
import { Prisma } from "@prisma/client";

// ── Fixtures ──────────────────────────────────────────────────────────────────
const CREATOR = "creator-1";
const CAMPAIGN = "camp-1";
const VA = "va-1";
// 08:00 America/Los_Angeles (PDT) — before the 09:00 shift start, so the first
// grid slot (09:00 local) is warmup-doable and qualifies.
const NOW = new Date("2026-07-08T15:00:00.000Z");
const MIN = 60_000;

interface PostRec {
  id: string;
  scheduledAt: Date;
  campaignId: string;
  userId: string;
  status: string;
}

/**
 * Build an in-memory Prisma fake that models the transaction-scoped advisory
 * lock. `createImpl` is the row-create the test's `createPost` callback drives
 * (so a test can inject a one-shot P2002).
 */
function makeFakePrisma(createImpl?: (data: Record<string, unknown>, store: PostRec[]) => PostRec) {
  const store: PostRec[] = [];
  let seq = 0;
  // key → tail of the FIFO wait chain (resolves when the current holder releases).
  const lockTails = new Map<string, Promise<void>>();

  const model = {
    vaAssignment: {
      findUnique: async ({ where }: { where: { creatorUserId?: string; vaUserId?: string } }) =>
        where.creatorUserId === CREATOR ? { vaUserId: VA, vpnRegion: null } : null,
      findMany: async ({ where }: { where: { vaUserId?: string } }) =>
        where.vaUserId === VA ? [{ creatorUserId: CREATOR }] : [],
    },
    vaProfile: {
      findUnique: async ({ where }: { where: { vaUserId: string } }) =>
        where.vaUserId === VA ? { timezone: "America/Los_Angeles", workingHours: null } : null,
    },
    campaign: {
      findMany: async () => [
        { id: CAMPAIGN, userId: CREATOR, dailyVideos: 3, postIntervalMin: 120 },
      ],
    },
    scheduledPost: {
      // Placed pool (the stagger read that MUST reflect a committed sibling).
      findMany: async () =>
        store
          .filter((p) => ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING"].includes(p.status))
          .map((p) => ({ scheduledAt: p.scheduledAt })),
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }): Promise<PostRec> => {
        if (createImpl) return createImpl(data, store);
        const rec: PostRec = {
          id: `p-${++seq}`,
          scheduledAt: data.scheduledAt as Date,
          campaignId: data.campaignId as string,
          userId: data.userId as string,
          status: (data.status as string) ?? "SCHEDULED",
        };
        store.push(rec);
        return rec;
      },
    },
  };

  const makeTx = (releaseRef: { release: (() => void) | null }) => ({
    ...model,
    // Model pg_advisory_xact_lock as a per-key async mutex. get+set is
    // synchronous (single-threaded), so two callers can never both read an
    // empty tail — the second queues behind the first.
    $executeRaw: async (_sql: Prisma.Sql): Promise<number> => {
      const key = "va-slot"; // one VA in this fixture
      const prev = lockTails.get(key) ?? Promise.resolve();
      let release!: () => void;
      const mine = new Promise<void>((r) => (release = r));
      lockTails.set(key, prev.then(() => mine));
      await prev; // block until the current holder releases
      releaseRef.release = release;
      return 1;
    },
  });

  const prisma = {
    ...model,
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const releaseRef: { release: (() => void) | null } = { release: null };
      const tx = makeTx(releaseRef);
      try {
        return await fn(tx);
      } finally {
        // Release the advisory lock on commit/rollback (tx end).
        if (releaseRef.release) releaseRef.release();
      }
    },
  };

  return { prisma, store };
}

describe("createManagedUltraPost — per-VA slot serialization (S.bug0)", () => {
  it("two concurrent creates for the SAME VA get DISTINCT slots (≥ VA-min-gap apart)", async () => {
    const { prisma, store } = makeFakePrisma();
    // Re-mock @/lib/prisma with this fake for the duration of the module import.
    vi.doMock("@/lib/prisma", () => ({ prisma }));
    // Fresh module graph so snap-schedule + schedule-context bind to the fake.
    vi.resetModules();
    const { createManagedUltraPost } = await import("@/lib/ultra/snap-schedule");

    const args = {
      campaignId: CAMPAIGN,
      creatorUserId: CREATOR,
      requestedAt: NOW,
      now: NOW,
      createPost: (tx: any, slot: Date) =>
        tx.scheduledPost.create({
          data: { scheduledAt: slot, campaignId: CAMPAIGN, userId: CREATOR, status: "SCHEDULED" },
        }),
    };

    // Fire BOTH creates concurrently — the advisory lock must serialize them.
    const [a, b] = await Promise.all([
      createManagedUltraPost(args),
      createManagedUltraPost(args),
    ]);

    expect("conflict" in a).toBe(false);
    expect("conflict" in b).toBe(false);
    const slotA = (a as { slot: Date }).slot;
    const slotB = (b as { slot: Date }).slot;

    // The decisive property: the two slots are DISTINCT and ≥ the 15-min VA
    // stagger apart (the 2nd re-snapped around the 1st's committed placed time).
    expect(slotA.getTime()).not.toBe(slotB.getTime());
    expect(Math.abs(slotA.getTime() - slotB.getTime())).toBeGreaterThanOrEqual(15 * MIN);

    // Both rows were persisted, at those two distinct instants.
    expect(store).toHaveLength(2);
    const times = store.map((p) => p.scheduledAt.getTime()).sort();
    expect(times[0]).not.toBe(times[1]);

    vi.doUnmock("@/lib/prisma");
    vi.resetModules();
  });

  it("a P2002 on the slot-unique index triggers a bounded re-snap retry that succeeds", async () => {
    let createAttempts = 0;
    const { prisma, store } = makeFakePrisma((data, s) => {
      createAttempts += 1;
      if (createAttempts === 1) {
        // First insert loses the exact-instant race → the partial-unique index
        // rejects it. createManagedUltraPost must catch + re-snap + retry.
        throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
          meta: { target: "ScheduledPost_campaignId_scheduledAt_active_key" },
        });
      }
      const rec: PostRec = {
        id: `p-${s.length + 1}`,
        scheduledAt: data.scheduledAt as Date,
        campaignId: data.campaignId as string,
        userId: data.userId as string,
        status: (data.status as string) ?? "SCHEDULED",
      };
      s.push(rec);
      return rec;
    });

    vi.doMock("@/lib/prisma", () => ({ prisma }));
    vi.resetModules();
    const { createManagedUltraPost } = await import("@/lib/ultra/snap-schedule");

    const result = await createManagedUltraPost({
      campaignId: CAMPAIGN,
      creatorUserId: CREATOR,
      requestedAt: NOW,
      now: NOW,
      createPost: (tx: any, slot: Date) =>
        tx.scheduledPost.create({
          data: { scheduledAt: slot, campaignId: CAMPAIGN, userId: CREATOR, status: "SCHEDULED" },
        }),
    });

    // The retry happened (2 create attempts) and the post was ultimately created.
    expect(createAttempts).toBe(2);
    expect("conflict" in result).toBe(false);
    expect((result as { ok: boolean }).ok).toBe(true);
    expect(store).toHaveLength(1);

    vi.doUnmock("@/lib/prisma");
    vi.resetModules();
  });
});
