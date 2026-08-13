/**
 * Stress tests — Pay cycle scale.
 *
 * closePayCycle loops through all PayCycleEntry rows and does 2 DB calls per
 * entry (findFirst + create) on top of the calculatePayCycleEntries scan.
 *
 * At 500 creators this is 500 * 2 = 1000 DB calls from closePayCycle alone,
 * plus N from calculatePayCycleEntries. We measure JS execution time only
 * (Prisma is mocked) — this catches O(n²) regressions in our business logic.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  payCycles: new Map<string, any>(),
  payCycleEntries: new Map<string, any>(), // key: `${payCycleId}:${creatorId}`
  payments: new Map<string, any>(),
  scheduledPosts: new Map<string, any>(),
  payoutInfos: new Map<string, any>(),
  seq: 0,
}));

// Legacy (non-Connect) close path — keep the Connect toggle OFF.
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  getWisePayoutsEnabled: vi.fn(async () => true),
  // Per-creator rails: resolveRailFacts consults the launch gate (empty = all).
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const prisma: any = {
    // closePayCycle mints + closes in ONE interactive tx under the boundary
    // lock; passthrough so tx === prisma and $executeRaw takes the (best-effort)
    // lock. Self-ref resolves lazily at call time.
    $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
    $executeRaw: vi.fn(async () => 0),
    // Routing resolver reads the brand's chosen rail; default STRIPE_CONNECT so
    // (with the Connect toggle OFF above) these exercise the LEGACY path.
    user: {
      findUnique: vi.fn(async () => ({ brandPayoutMethod: "STRIPE_CONNECT" })),
    },
    paymentIntegration: {
      findFirst: vi.fn(async () => null),
    },
    // Escrow epic (U3 round 2, C2): read UNCONDITIONALLY by closePayCycle's
    // era-mutual-exclusion check. This store never sets escrowEnabled on the
    // `user` mock above, so the escrow branch stays fully inert.
    payCycleFunding: {
      findUnique: vi.fn(async () => null),
    },
    escrowReservation: {
      findUnique: vi.fn(async () => null),
    },
    // Per-creator rails: overrides read in-tx (none in the stress store) + the
    // railAtClose stamp updateMany added to every close.
    brandMembership: {
      findMany: vi.fn(async () => []),
    },
    // Pay stack 3: closePayCycle reads the campaign's cyclePayoutMode/
    // maturityWindowDays override directly (separate from payCycle.findUnique's
    // own nested `campaign` shape used by computePayCycleEntryValues below).
    // null/null here inherits the site default (CYCLE_ONLY, mocked above) — no
    // settlement row is created, so every stress assertion stays byte-identical.
    campaign: {
      findUnique: vi.fn(async () => ({ cyclePayoutMode: null, maturityWindowDays: null })),
    },
    payCycle: {
      findUnique: vi.fn(async ({ where, include }: any) => {
        const pc = store.payCycles.get(where.id);
        if (!pc) return null;
        if (!include) return pc;
        return {
          ...pc,
          campaign: {
            paymentPerVideo: pc.paymentPerVideo ?? 50,
            basePayMinViews: pc.basePayMinViews ?? 0,
            viewBonuses: pc.viewBonuses ?? [],
            viewBonusMode: pc.viewBonusMode ?? "ADD",
            cpmRate: pc.cpmRate ?? null,
            cpmViewUnit: pc.cpmViewUnit ?? 1000,
            cpmCapViews: pc.cpmCapViews ?? null,
            cpmTiers: pc.cpmTiers ?? null,
            cpmMode: pc.cpmMode ?? "ADD",
            cpmMinViews: pc.cpmMinViews ?? null,
          },
        };
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const pc = store.payCycles.get(where.id);
        if (!pc) throw new Error("Not found");
        const next = { ...pc, ...data };
        store.payCycles.set(where.id, next);
        return next;
      }),
    },
    // Durable pay claims (owner ruling 2026-08-13): the shared video-group
    // resolver reads this table to exclude already-paid identities, and the
    // close writes it. Empty = nothing claimed yet, the pre-claim behaviour
    // these tests were written against.
    payCycleVideoClaim: {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    platformPost: {
      // The close now reads platformPost ONLY (the shared eligible-posts
      // selector). Derive one PlatformPost row per seeded ScheduledPost target,
      // filtered by the cycle's exclusive postedAt window [gte, lt); a target
      // with no publishedAt (the calculate-scale seeds) defaults to an in-window
      // date. Snapshot columns are null so every row falls back to the campaign
      // rate (the legacy pre-snapshot assumptions these stress tests assert).
      findMany: vi.fn(async ({ where }: any) => {
        const gte = where?.postedAt?.gte;
        const lt = where?.postedAt?.lt;
        const DEFAULT_POSTED = new Date("2026-01-03T00:00:00.000Z");
        const rows: any[] = [];
        for (const p of store.scheduledPosts.values()) {
          if (p.status !== "PUBLISHED") continue;
          for (const t of p.targets) {
            const postedAt = t.publishedAt ?? DEFAULT_POSTED;
            if (gte && postedAt < gte) continue;
            if (lt && postedAt >= lt) continue;
            rows.push({
              id: `${p.id}:pp`,
              platform: "instagram",
              viewCount: t.viewCount ?? 0,
              mediaUrl: null,
              postedAt,
              excludeFromEarnings: false,
              markedIrrelevantAt: null,
              paymentPerVideoSnapshot: null,
              basePayMinViewsSnapshot: 0,
              viewBonusesSnapshot: null,
              viewBonusModeSnapshot: "REPLACE",
              cpmRateSnapshot: null,
              cpmViewUnitSnapshot: 1000,
              cpmCapViewsSnapshot: null,
              cpmTiersSnapshot: null,
              cpmModeSnapshot: "ADD",
              cpmMinViewsSnapshot: null,
              tierEvaluationModeSnapshot: "PER_VIDEO",
              manualEarningsOverride: null,
              overrideSource: null,
              unifiedVideoLink: null,
              connectedAccount: { userId: p.userId, campaign: null },
            });
          }
        }
        return rows;
      }),
    },
    payCycleEntry: {
      upsert: vi.fn(async ({ where, update, create }: any) => {
        const key = `${where.payCycleId_creatorId.payCycleId}:${where.payCycleId_creatorId.creatorId}`;
        if (store.payCycleEntries.has(key)) {
          const existing = store.payCycleEntries.get(key);
          const next = { ...existing, ...update };
          store.payCycleEntries.set(key, next);
          return next;
        }
        const rec = { ...create, id: `entry-${++store.seq}` };
        store.payCycleEntries.set(key, rec);
        return rec;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.payCycleEntries.values()].filter(
          (e) => e.payCycleId === where.payCycleId,
        );
      }),
      // calculatePayCycleEntries prunes stale entries (creators no longer in
      // the recomputed set) via deleteMany with a `notIn` creatorId filter.
      deleteMany: vi.fn(async ({ where }: any) => {
        const notIn: string[] = where.creatorId?.notIn ?? [];
        let count = 0;
        for (const [key, e] of [...store.payCycleEntries.entries()]) {
          if (e.payCycleId === where.payCycleId && !notIn.includes(e.creatorId)) {
            store.payCycleEntries.delete(key);
            count++;
          }
        }
        return { count };
      }),
      // Re-derives payCycle.totalAmount by summing totalPay over entries.
      aggregate: vi.fn(async ({ where }: any) => {
        let sum = 0;
        for (const e of store.payCycleEntries.values()) {
          if (e.payCycleId === where.payCycleId) sum += Number(e.totalPay ?? 0);
        }
        return { _sum: { totalPay: sum } };
      }),
    },
    scheduledPost: {
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.scheduledPosts.values()].filter(
          (p) =>
            (where.campaignId ? p.campaignId === where.campaignId : true) &&
            p.status === "PUBLISHED",
        );
      }),
    },
    creatorPayoutInfo: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.creatorId_brandId.creatorId}:${where.creatorId_brandId.brandId}`;
        return store.payoutInfos.get(key) ?? null;
      }),
    },
    payment: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      findFirst: vi.fn(async ({ where }: any) => {
        // closePayCycle now gates idempotency on (payCycleId, creatorId)
        // instead of amount — see lib/pay-cycle-service.ts. Match the new
        // contract so re-running the cycle finds existing payments.
        return (
          [...store.payments.values()].find(
            (p) =>
              p.payCycleId === where.payCycleId &&
              p.creatorId === where.creatorId &&
              where.status.in.includes(p.status),
          ) ?? null
        );
      }),
      // Read-based reconcile loads all existing payments for the cycle at once.
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.payments.values()].filter(
          (p) => !where?.payCycleId || p.payCycleId === where.payCycleId,
        );
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.payments.get(where.id);
        if (!existing) throw new Error("Payment not found");
        const updated = { ...existing, ...data };
        store.payments.set(where.id, updated);
        return updated;
      }),
      create: vi.fn(async ({ data }: any) => {
        const id = `payment-${++store.seq}`;
        const rec = {
          ...data,
          id,
          createdAt: new Date(),
        };
        store.payments.set(id, rec);
        return rec;
      }),
    },
  };
  return { prisma };
});

const { closePayCycle, calculatePayCycleEntries } = await import(
  "@/lib/pay-cycle-service"
);

function seedPayCycleWithEntries(creatorCount: number) {
  const payCycleId = "cycle-1";
  store.payCycles.set(payCycleId, {
    id: payCycleId,
    brandId: "brand-1",
    campaignId: "camp-1",
    frequency: "WEEKLY",
    periodStart: new Date("2026-01-01"),
    periodEnd: new Date("2026-01-08"),
    status: "OPEN",
    paymentPerVideo: 50,
    basePayMinViews: 0,
    viewBonuses: [],
    viewBonusMode: "ADD",
  });

  // Seed one PUBLISHED post per creator. closePayCycle now re-runs
  // calculatePayCycleEntries (audit) which re-derives entries from posts —
  // pre-seeded entries alone would be pruned by the stale-entry deleteMany.
  // basePayMinViews is 0, so every post qualifies (basePay 50, totalPay 50).
  for (let i = 0; i < creatorCount; i += 1) {
    store.scheduledPosts.set(`post-${i}`, {
      id: `post-${i}`,
      userId: `creator-${i}`,
      campaignId: "camp-1",
      status: "PUBLISHED",
      targets: [
        { viewCount: 1000, publishedAt: new Date("2026-01-03T00:00:00.000Z") },
      ],
    });
    store.payoutInfos.set(`creator-${i}:brand-1`, {
      creatorId: `creator-${i}`,
      brandId: "brand-1",
      method: "PAYPAL",
    });
  }

  return payCycleId;
}

function seedPostsForCalculate(creatorCount: number, postsPerCreator: number) {
  store.payCycles.set("cycle-calc", {
    id: "cycle-calc",
    brandId: "brand-1",
    campaignId: "camp-calc",
    frequency: "WEEKLY",
    periodStart: new Date("2026-01-01"),
    periodEnd: new Date("2026-01-08"),
    status: "OPEN",
    paymentPerVideo: 50,
    basePayMinViews: 500,
    viewBonuses: [
      { views: 10_000, bonus: 100 },
      { views: 100_000, bonus: 500 },
    ],
    viewBonusMode: "ADD",
  });

  let seq = 0;
  for (let c = 0; c < creatorCount; c += 1) {
    for (let p = 0; p < postsPerCreator; p += 1) {
      const id = `post-${seq++}`;
      store.scheduledPosts.set(id, {
        id,
        userId: `creator-${c}`,
        campaignId: "camp-calc",
        status: "PUBLISHED",
        targets: [{ viewCount: 1_000 }],
      });
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  store.payCycles.clear();
  store.payCycleEntries.clear();
  store.payments.clear();
  store.scheduledPosts.clear();
  store.payoutInfos.clear();
  store.seq = 0;
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("Stress: closePayCycle", () => {
  it("500 creators: closes in <5s wall-clock, creates exactly 500 Payments", async () => {
    const payCycleId = seedPayCycleWithEntries(500);

    const t0 = Date.now();
    await closePayCycle(payCycleId);
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(5000);
    expect(store.payments.size).toBe(500);

    // All payments are PENDING and PAYPAL (from seeded payoutInfos)
    const payments = [...store.payments.values()];
    expect(payments.every((p) => p.status === "PENDING")).toBe(true);
    expect(payments.every((p) => p.method === "PAYPAL")).toBe(true);

    // PayCycle status is CLOSED
    expect(store.payCycles.get(payCycleId)!.status).toBe("CLOSED");
  });

  it("500 creators: re-closing is idempotent — no duplicate Payments", async () => {
    const payCycleId = seedPayCycleWithEntries(500);

    await closePayCycle(payCycleId);
    expect(store.payments.size).toBe(500);

    // Second close should throw because status is no longer OPEN
    // (closePayCycle guards against this).
    await expect(closePayCycle(payCycleId)).rejects.toThrow(
      /pay cycle is not open/i,
    );

    // Payment count unchanged
    expect(store.payments.size).toBe(500);
  });

  it("500 creators: re-running with status forced back to OPEN still doesn't duplicate Payments", async () => {
    const payCycleId = seedPayCycleWithEntries(500);

    await closePayCycle(payCycleId);
    expect(store.payments.size).toBe(500);

    // Simulate an accidental re-open (operator error) — should still dedupe
    // via the findFirst check inside closePayCycle.
    const pc = store.payCycles.get(payCycleId)!;
    store.payCycles.set(payCycleId, { ...pc, status: "OPEN", closedAt: null });

    await closePayCycle(payCycleId);

    // Still 500 — the findFirst inside the loop should catch existing PENDING
    expect(store.payments.size).toBe(500);
  });
});

describe("Stress: calculatePayCycleEntries", () => {
  it("500 creators x 10 posts each (5000 posts) — completes in <3s", async () => {
    seedPostsForCalculate(500, 10);

    const t0 = Date.now();
    await calculatePayCycleEntries("cycle-calc");
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(3000);
    expect(store.payCycleEntries.size).toBe(500);

    // Each creator should have 10 videos, 10k views, $500 base + $100 bonus (>= 10k tier).
    // Money fields are Prisma.Decimal (audit P1-8) — compare numerically.
    const sample = [...store.payCycleEntries.values()][0];
    expect(sample.videoCount).toBe(10);
    expect(sample.totalViews).toBe(10_000);
    expect(Number(sample.basePay)).toBe(500);
    expect(Number(sample.bonusPay)).toBe(100);
    expect(Number(sample.totalPay)).toBe(600);
  });

  it("10 creators x 1000 posts each (10000 posts) — no O(n²) regression", async () => {
    seedPostsForCalculate(10, 1000);

    const t0 = Date.now();
    await calculatePayCycleEntries("cycle-calc");
    const elapsed = Date.now() - t0;

    // Should be linear in post count. 10k posts ~ tens of ms in pure JS.
    expect(elapsed).toBeLessThan(3000);
    expect(store.payCycleEntries.size).toBe(10);

    const sample = [...store.payCycleEntries.values()][0];
    expect(sample.videoCount).toBe(1000);
    expect(sample.totalViews).toBe(1_000_000);
  });
});
