/**
 * Unit test — generateDailyWarmupTasks idempotency + scoping.
 *
 * The daily generation must be safe to run more than once per UTC day (cron
 * retry, a second replica winning the lock race, manual re-trigger). We model
 * Prisma with an in-memory store whose warmupTask.createMany honours
 * skipDuplicates against the @@unique([connectedAccountId, day]) key, then
 * assert a second run for the same day creates nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── In-memory Prisma store ──────────────────────────────────────────────────
interface Assignment {
  vaUserId: string;
  creatorUserId: string;
}
interface Account {
  id: string;
  userId: string;
  disconnectedAt: Date | null;
  platform: string;
}
interface WarmupRow {
  vaUserId: string;
  creatorUserId: string;
  connectedAccountId: string;
  day: number;
}

const state = vi.hoisted(() => ({
  assignments: [] as Assignment[],
  accounts: [] as Account[],
  // Keyed by `${connectedAccountId}:${day}` to model the composite @@unique.
  warmupTasks: new Map<string, WarmupRow>(),
}));

const mockPrisma = vi.hoisted(() => ({
  vaAssignment: {
    findMany: vi.fn(async () =>
      state.assignments.map((a) => ({
        vaUserId: a.vaUserId,
        creatorUserId: a.creatorUserId,
      })),
    ),
  },
  connectedAccount: {
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          userId: { in: string[] };
          disconnectedAt: null;
          platform: { in: string[] };
        };
      }) =>
        state.accounts
          .filter(
            (acc) =>
              where.userId.in.includes(acc.userId) &&
              acc.disconnectedAt === null &&
              where.platform.in.includes(acc.platform),
          )
          .map((acc) => ({ id: acc.id, userId: acc.userId })),
    ),
  },
  warmupTask: {
    createMany: vi.fn(
      async ({
        data,
        skipDuplicates,
      }: {
        data: WarmupRow[];
        skipDuplicates?: boolean;
      }) => {
        let count = 0;
        for (const row of data) {
          const key = `${row.connectedAccountId}:${row.day}`;
          if (state.warmupTasks.has(key)) {
            if (skipDuplicates) continue;
            throw new Error("Unique constraint violation");
          }
          state.warmupTasks.set(key, row);
          count += 1;
        }
        return { count };
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { generateDailyWarmupTasks, warmupDayIndex } from "@/lib/va/warmup-queue";

const NOW = new Date("2026-07-03T09:00:00.000Z");

describe("generateDailyWarmupTasks", () => {
  beforeEach(() => {
    state.assignments = [
      { vaUserId: "va1", creatorUserId: "creatorA" },
      { vaUserId: "va2", creatorUserId: "creatorB" },
    ];
    state.accounts = [
      { id: "accA1", userId: "creatorA", disconnectedAt: null, platform: "INSTAGRAM" },
      { id: "accA2", userId: "creatorA", disconnectedAt: null, platform: "TIKTOK" },
      // YouTube — NOT warmup-eligible, excluded by platform filter.
      { id: "accA3", userId: "creatorA", disconnectedAt: null, platform: "YOUTUBE" },
      // Disconnected — excluded.
      { id: "accA4", userId: "creatorA", disconnectedAt: new Date(), platform: "INSTAGRAM" },
      { id: "accB1", userId: "creatorB", disconnectedAt: null, platform: "INSTAGRAM" },
    ];
    state.warmupTasks = new Map();
    vi.clearAllMocks();
  });

  it("creates one task per eligible (IG/TikTok, connected) account", async () => {
    const summary = await generateDailyWarmupTasks(NOW);
    expect(summary.day).toBe(warmupDayIndex(NOW));
    expect(summary.assignments).toBe(2);
    // accA1, accA2, accB1 — YouTube + disconnected excluded.
    expect(summary.eligibleAccounts).toBe(3);
    expect(summary.created).toBe(3);
    expect(state.warmupTasks.size).toBe(3);
  });

  it("is idempotent — a second run for the same day creates nothing", async () => {
    await generateDailyWarmupTasks(NOW);
    const second = await generateDailyWarmupTasks(NOW);
    expect(second.created).toBe(0);
    expect(state.warmupTasks.size).toBe(3);
  });

  it("stamps the correct VA per creator's account", async () => {
    await generateDailyWarmupTasks(NOW);
    const day = warmupDayIndex(NOW);
    expect(state.warmupTasks.get(`accA1:${day}`)?.vaUserId).toBe("va1");
    expect(state.warmupTasks.get(`accB1:${day}`)?.vaUserId).toBe("va2");
  });

  it("no assignments → no work, no createMany call", async () => {
    state.assignments = [];
    const summary = await generateDailyWarmupTasks(NOW);
    expect(summary.created).toBe(0);
    expect(mockPrisma.warmupTask.createMany).not.toHaveBeenCalled();
  });
});
