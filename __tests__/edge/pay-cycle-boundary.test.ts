/**
 * Edge case — Video published at exactly the pay-cycle period boundary.
 *
 * FIXED: calculatePayCycleEntries in lib/pay-cycle-service.ts now uses:
 *   targets.publishedAt: { gte: periodStart, lt: periodEnd }
 *
 * The upper bound is EXCLUSIVE, so a video published at exactly `periodEnd`
 * belongs ONLY to the next cycle (which has `periodStart = periodEnd` of
 * the previous cycle). This prevents the boundary-millisecond double-count.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── In-memory Prisma stores ────────────────────────────────────────────────
type ScheduledPost = {
  id: string;
  userId: string;
  campaignId: string;
  status: string;
  targets: Array<{ viewCount: number | null; publishedAt: Date | null }>;
};

const state = vi.hoisted(() => ({
  payCycles: new Map<string, unknown>(),
  payCycleEntries: [] as Array<Record<string, unknown>>,
  scheduledPosts: [] as ScheduledPost[],
  campaign: {
    paymentPerVideo: 10,
    basePayMinViews: 0,
    viewBonuses: [] as unknown[],
    viewBonusMode: "ADD",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
  },
}));

const mockPrisma = vi.hoisted(() => ({
  payCycle: {
    findUnique: vi.fn(async ({ where, include }: { where: { id: string }; include?: unknown }) => {
      const pc = state.payCycles.get(where.id);
      if (!pc || !include) return pc ?? null;
      return { ...(pc as Record<string, unknown>), campaign: { ...state.campaign } };
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = state.payCycles.get(where.id);
      if (!row) throw new Error("not found");
      const merged = { ...row, ...data };
      state.payCycles.set(where.id, merged);
      return merged;
    }),
  },
  scheduledPost: {
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          campaignId?: string;
          campaign?: { brandId: string };
          // The service passes `status: { in: [...] }` (PUBLISHED +
          // PARTIALLY_PUBLISHED). A plain string is also supported defensively.
          status: string | { in: string[] };
          targets: {
            some: {
              publishedAt: { gte: Date; lt?: Date; lte?: Date };
            };
          };
        };
      }) => {
        const filter = where.targets.some.publishedAt;
        const { gte } = filter;
        // Support both `lt` (exclusive, current impl) and `lte` (legacy, if
        // callers ever pass it). The boundary case below exercises `lt`.
        const ltMs = filter.lt?.getTime();
        const lteMs = filter.lte?.getTime();
        const statusMatches = (s: string): boolean =>
          typeof where.status === "string"
            ? s === where.status
            : where.status.in.includes(s);
        return state.scheduledPosts
          .filter(
            (p) =>
              (where.campaignId ? p.campaignId === where.campaignId : true) &&
              statusMatches(p.status),
          )
          .filter((p) =>
            p.targets.some((t) => {
              if (!t.publishedAt) return false;
              const ts = t.publishedAt.getTime();
              if (ts < gte.getTime()) return false;
              if (ltMs !== undefined) return ts < ltMs;
              if (lteMs !== undefined) return ts <= lteMs;
              return true;
            }),
          )
          .map((p) => ({
            ...p,
            targets: p.targets.map((t) => ({ viewCount: t.viewCount })),
          }));
      },
    ),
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
    // filtered by the cycle's EXCLUSIVE postedAt window [gte, lt) — the same
    // boundary the old scheduledPost.targets.publishedAt filter enforced. All
    // snapshot columns are null so every row falls back to the campaign's
    // current rate (the legacy pre-snapshot behaviour these tests assert).
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          connectedAccount?: {
            campaign?: { brandId?: string };
            disconnectedAt?: unknown;
          };
          postedAt: { gte: Date; lt?: Date; lte?: Date };
        };
      }) => {
        const { gte } = where.postedAt;
        const ltMs = where.postedAt.lt?.getTime();
        const lteMs = where.postedAt.lte?.getTime();
        const rows: Array<Record<string, unknown>> = [];
        for (const p of state.scheduledPosts) {
          if (p.status !== "PUBLISHED") continue;
          for (const t of p.targets) {
            if (!t.publishedAt) continue;
            const ts = t.publishedAt.getTime();
            if (ts < gte.getTime()) continue;
            if (ltMs !== undefined && ts >= ltMs) continue;
            if (lteMs !== undefined && ts > lteMs) continue;
            rows.push({
              id: `${p.id}:pp`,
              platform: "instagram",
              viewCount: t.viewCount ?? 0,
              mediaUrl: null,
              postedAt: t.publishedAt,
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
      },
    ),
  },
  payCycleEntry: {
    upsert: vi.fn(
      async ({
        where,
        update,
        create,
      }: {
        where: { payCycleId_creatorId: { payCycleId: string; creatorId: string } };
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      }) => {
        const idx = state.payCycleEntries.findIndex(
          (e) =>
            e.payCycleId === where.payCycleId_creatorId.payCycleId &&
            e.creatorId === where.payCycleId_creatorId.creatorId,
        );
        if (idx >= 0) {
          state.payCycleEntries[idx] = { ...state.payCycleEntries[idx], ...update };
          return state.payCycleEntries[idx];
        }
        state.payCycleEntries.push({ ...create });
        return create;
      },
    ),
    // calculatePayCycleEntries prunes stale entries — creators no longer in
    // the freshly-recomputed set — via deleteMany with a `notIn` filter.
    deleteMany: vi.fn(
      async ({
        where,
      }: {
        where: { payCycleId: string; creatorId?: { notIn?: string[] } };
      }) => {
        const notIn = where.creatorId?.notIn ?? [];
        let removed = 0;
        for (let i = state.payCycleEntries.length - 1; i >= 0; i--) {
          const e = state.payCycleEntries[i] as {
            payCycleId?: string;
            creatorId?: string;
          };
          if (
            e.payCycleId === where.payCycleId &&
            !notIn.includes(e.creatorId ?? "")
          ) {
            state.payCycleEntries.splice(i, 1);
            removed++;
          }
        }
        return { count: removed };
      },
    ),
    // calculatePayCycleEntries re-derives payCycle.totalAmount by summing
    // totalPay over the persisted entry set.
    aggregate: vi.fn(
      async ({ where }: { where: { payCycleId: string } }) => {
        let sum = 0;
        for (const e of state.payCycleEntries) {
          const row = e as { payCycleId?: string; totalPay?: unknown };
          if (row.payCycleId !== where.payCycleId) continue;
          sum += Number(row.totalPay ?? 0);
        }
        return { _sum: { totalPay: sum } };
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { calculatePayCycleEntries } from "@/lib/pay-cycle-service";

function seedCycle(id: string, periodStart: Date, periodEnd: Date): void {
  state.payCycles.set(id, {
    id,
    campaignId: "camp-1",
    brandId: "brand-1",
    periodStart,
    periodEnd,
    status: "OPEN",
  });
}

function seedPost(id: string, publishedAt: Date): void {
  state.scheduledPosts.push({
    id,
    userId: "creator-1",
    campaignId: "camp-1",
    status: "PUBLISHED",
    targets: [{ viewCount: 100, publishedAt }],
  });
}

beforeEach(() => {
  state.payCycles.clear();
  state.payCycleEntries.length = 0;
  state.scheduledPosts.length = 0;
  vi.clearAllMocks();
});

describe("Pay-cycle boundary math", () => {
  it("video strictly before periodEnd is included in the cycle (upper bound exclusive)", async () => {
    // Jan cycle is [Jan 1 00:00, Feb 1 00:00). A video at Jan 31 23:59:59.999
    // is strictly less than Feb 1 00:00 so it's included in January.
    seedCycle(
      "pc-jan",
      new Date("2024-01-01T00:00:00.000Z"),
      new Date("2024-02-01T00:00:00.000Z"),
    );
    seedPost("post-last-jan", new Date("2024-01-31T23:59:59.999Z"));
    await calculatePayCycleEntries("pc-jan");
    expect(state.payCycleEntries).toHaveLength(1);
    expect((state.payCycleEntries[0] as { videoCount: number }).videoCount).toBe(1);
  });

  it("video at 2024-02-01T00:00:00.000Z is NOT included in January cycle (when Jan ends 23:59:59.999)", async () => {
    seedCycle(
      "pc-jan",
      new Date("2024-01-01T00:00:00.000Z"),
      new Date("2024-01-31T23:59:59.999Z"),
    );
    seedPost("post-feb-1", new Date("2024-02-01T00:00:00.000Z"));
    await calculatePayCycleEntries("pc-jan");
    expect(state.payCycleEntries).toHaveLength(0);
  });

  it("video at 2024-02-01T00:00:00.000Z IS included in February cycle (periodStart=Feb 1 00:00)", async () => {
    seedCycle(
      "pc-feb",
      new Date("2024-02-01T00:00:00.000Z"),
      new Date("2024-02-29T23:59:59.999Z"),
    );
    seedPost("post-feb-1", new Date("2024-02-01T00:00:00.000Z"));
    await calculatePayCycleEntries("pc-feb");
    expect(state.payCycleEntries).toHaveLength(1);
  });

  it("back-to-back cycles sharing a boundary millisecond: video counted in exactly ONE cycle (not both)", async () => {
    // REGRESSION GUARD (Bug 5): With the exclusive upper bound (`lt`), a
    // post published at exactly the boundary (Jan's periodEnd == Feb's
    // periodStart == 2024-02-01T00:00:00.000Z) is included ONLY in the
    // February cycle, never in both. Previously this asserted the buggy
    // double-count; flipped to lock in the fix.
    seedCycle(
      "pc-jan",
      new Date("2024-01-01T00:00:00.000Z"),
      new Date("2024-02-01T00:00:00.000Z"),
    );
    seedCycle(
      "pc-feb",
      new Date("2024-02-01T00:00:00.000Z"),
      new Date("2024-03-01T00:00:00.000Z"),
    );
    seedPost("post-boundary", new Date("2024-02-01T00:00:00.000Z"));

    await calculatePayCycleEntries("pc-jan");
    await calculatePayCycleEntries("pc-feb");

    // Exactly ONE entry — and it belongs to the February cycle.
    expect(state.payCycleEntries).toHaveLength(1);
    const entry = state.payCycleEntries[0] as {
      payCycleId: string;
      videoCount: number;
    };
    expect(entry.payCycleId).toBe("pc-feb");
    expect(entry.videoCount).toBe(1);
  });
});
