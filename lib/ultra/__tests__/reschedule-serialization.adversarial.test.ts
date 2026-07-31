/**
 * lib/ultra/__tests__/reschedule-serialization.adversarial.test.ts — Inc 5b/9 (D1).
 *
 * Proves `rescheduleManagedUltraPost` (the EDIT-path sibling of
 * `createManagedUltraPost`) serializes per-VA slot selection so two concurrent
 * reschedules for the SAME VA can never land on the same grid slot, that it
 * ACQUIRES the per-VA advisory lock ($executeRaw), and that the partial-unique
 * P2002 backstop triggers a bounded re-snap retry.
 *
 * The scheduler, the context loader, and `acquireVaSlotLockForCreator` are ALL
 * REAL — only Prisma is a hand-rolled in-memory fake that HONORS the advisory
 * lock (an async mutex acquired via `$executeRaw`, released when the tx settles),
 * so the 2nd waiter's placed-pool read genuinely reflects the 1st's committed
 * reschedule — reproducing the real Postgres serialization.
 */
import { describe, it, expect, vi } from "vitest";
import { Prisma } from "@prisma/client";

import { ENTITLED_MANAGED_CREATOR } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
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

/** Build an in-memory Prisma fake modelling the transaction-scoped advisory lock. */
function makeFakePrisma(opts?: {
  updateImpl?: (id: string, slot: Date, store: PostRec[]) => PostRec;
}) {
  // Two rows that BELONG to the VA's roster but sit a week in the PAST, so they
  // do NOT occupy any of today's grid slots until each is rescheduled forward.
  const store: PostRec[] = [
    { id: "r-A", scheduledAt: new Date("2026-07-01T15:00:00.000Z"), campaignId: CAMPAIGN, userId: CREATOR, status: "SCHEDULED" },
    { id: "r-B", scheduledAt: new Date("2026-07-01T16:00:00.000Z"), campaignId: CAMPAIGN, userId: CREATOR, status: "SCHEDULED" },
  ];
  let lockAcquisitions = 0;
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
        { id: CAMPAIGN, userId: CREATOR, dailyVideos: 3, postIntervalMin: 120, user: ENTITLED_MANAGED_CREATOR },
      ],
    },
    scheduledPost: {
      // Placed pool — TODAY's occupying rows (the stagger read that MUST reflect
      // a committed sibling). Past-dated seed rows are naturally excluded.
      findMany: async () =>
        store
          .filter(
            (p) =>
              ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING"].includes(p.status) &&
              p.scheduledAt.getTime() >= new Date("2026-07-08T00:00:00.000Z").getTime(),
          )
          .map((p) => ({ scheduledAt: p.scheduledAt })),
      findFirst: async () => null,
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { scheduledAt: Date };
      }): Promise<PostRec> => {
        if (opts?.updateImpl) return opts.updateImpl(where.id, data.scheduledAt, store);
        const rec = store.find((p) => p.id === where.id);
        if (!rec) throw new Error(`no row ${where.id}`);
        rec.scheduledAt = data.scheduledAt;
        return rec;
      },
    },
  };

  const makeTx = (releaseRef: { release: (() => void) | null }) => ({
    ...model,
    $executeRaw: async (_sql: Prisma.Sql): Promise<number> => {
      lockAcquisitions += 1;
      const key = "va-slot"; // one VA in this fixture
      const prev = lockTails.get(key) ?? Promise.resolve();
      let release!: () => void;
      const mine = new Promise<void>((r) => (release = r));
      lockTails.set(key, prev.then(() => mine));
      await prev;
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
        if (releaseRef.release) releaseRef.release();
      }
    },
  };

  return { prisma, store, lockAcquisitions: () => lockAcquisitions };
}

describe("rescheduleManagedUltraPost — per-VA slot serialization (D1)", () => {
  it("acquires the advisory lock and gives two concurrent reschedules DISTINCT slots (≥ VA-min-gap apart)", async () => {
    const fake = makeFakePrisma();
    vi.doMock("@/lib/prisma", () => ({ prisma: fake.prisma }));
    vi.resetModules();
    const { rescheduleManagedUltraPost } = await import("@/lib/ultra/snap-schedule");

    const mk = (id: string) => ({
      campaignId: CAMPAIGN,
      creatorUserId: CREATOR,
      requestedAt: NOW,
      now: NOW,
      updatePost: (tx: any, slot: Date) =>
        tx.scheduledPost.update({ where: { id }, data: { scheduledAt: slot } }),
    });

    const [a, b] = await Promise.all([
      rescheduleManagedUltraPost(mk("r-A")),
      rescheduleManagedUltraPost(mk("r-B")),
    ]);

    expect("conflict" in a).toBe(false);
    expect("conflict" in b).toBe(false);
    const slotA = (a as { slot: Date }).slot;
    const slotB = (b as { slot: Date }).slot;

    // The advisory lock was acquired once per reschedule (proves the lock path ran).
    expect(fake.lockAcquisitions()).toBe(2);
    // Distinct slots, ≥ the 15-min VA stagger apart (2nd re-snapped around the 1st).
    expect(slotA.getTime()).not.toBe(slotB.getTime());
    expect(Math.abs(slotA.getTime() - slotB.getTime())).toBeGreaterThanOrEqual(15 * MIN);

    // Both rows were rescheduled forward onto those two distinct instants.
    const rA = fake.store.find((p) => p.id === "r-A")!;
    const rB = fake.store.find((p) => p.id === "r-B")!;
    expect(rA.scheduledAt.getTime()).not.toBe(rB.scheduledAt.getTime());
    expect(new Set([rA.scheduledAt.getTime(), rB.scheduledAt.getTime()])).toEqual(
      new Set([slotA.getTime(), slotB.getTime()]),
    );

    vi.doUnmock("@/lib/prisma");
    vi.resetModules();
  });

  it("a P2002 on the slot-unique index triggers a bounded re-snap retry that succeeds", async () => {
    let attempts = 0;
    const fake = makeFakePrisma({
      updateImpl: (id, slot, store) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
            meta: { target: "ScheduledPost_campaignId_scheduledAt_active_key" },
          });
        }
        const rec = store.find((p) => p.id === id)!;
        rec.scheduledAt = slot;
        return rec;
      },
    });

    vi.doMock("@/lib/prisma", () => ({ prisma: fake.prisma }));
    vi.resetModules();
    const { rescheduleManagedUltraPost } = await import("@/lib/ultra/snap-schedule");

    const result = await rescheduleManagedUltraPost({
      campaignId: CAMPAIGN,
      creatorUserId: CREATOR,
      requestedAt: NOW,
      now: NOW,
      updatePost: (tx: any, slot: Date) =>
        tx.scheduledPost.update({ where: { id: "r-A" }, data: { scheduledAt: slot } }),
    });

    // The retry happened (2 update attempts) and the reschedule ultimately succeeded.
    expect(attempts).toBe(2);
    expect("conflict" in result).toBe(false);
    expect((result as { ok: boolean }).ok).toBe(true);

    vi.doUnmock("@/lib/prisma");
    vi.resetModules();
  });
});
