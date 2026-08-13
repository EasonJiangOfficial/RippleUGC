/**
 * Custom-window pay cycles — the entries calc and creation path must treat
 * a CUSTOM cycle identically to a preset one, reading the window from the
 * PayCycle ROW (periodStart/periodEnd), never deriving it from the cadence.
 *
 * Pins:
 *   1. createPayCycle persists frequency "CUSTOM" with the explicit window.
 *   2. calculatePayCycleEntries queries posts with the ROW's odd 33-day
 *      window (gte periodStart, lt periodEnd — same exclusive upper bound
 *      as presets) and pays entries from posts inside it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  payCycle: {
    findUnique: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
  },
  payCycleEntry: {
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    aggregate: vi.fn(),
  },
  scheduledPost: {
    findMany: vi.fn(),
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
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  calculatePayCycleEntries,
  createPayCycle,
} from "@/lib/pay-cycle-service";
import { Prisma } from "@prisma/client";

function money(value: unknown): number {
  if (value instanceof Prisma.Decimal) return value.toNumber();
  if (typeof value === "number") return value;
  throw new Error(`Expected a Decimal or number, got ${typeof value}`);
}

// An odd 33-day window no preset cadence could produce.
const CUSTOM_START = new Date("2026-07-03T00:00:00.000Z");
const CUSTOM_END = new Date("2026-08-05T00:00:00.000Z");
const IN_WINDOW = new Date("2026-07-15T00:00:00.000Z");

// The close now reads `prisma.platformPost.findMany` ONLY (the shared eligible-
// posts selector), never `scheduledPost` — seeds are PlatformPost rows exactly
// as `selectEligiblePayCyclePosts` selects them (modeled on the canonical
// `ppRow` in pay-cycle-native-close-parity.test.ts).
let _ppSeq = 0;
function makePlatformPost(
  userId: string,
  viewCount: number,
  opts: {
    id?: string;
    platform?: string;
    postedAt?: Date;
    excludeFromEarnings?: boolean;
    markedIrrelevantAt?: Date | null;
    manualEarningsOverride?: number | string | Prisma.Decimal | null;
    overrideSource?: string | null;
    unifiedVideoId?: string | null;
    paymentPerVideoSnapshot?: number | Prisma.Decimal | null;
    basePayMinViewsSnapshot?: number;
    viewBonusesSnapshot?: unknown;
    viewBonusModeSnapshot?: string;
    cpmRateSnapshot?: number | Prisma.Decimal | null;
    cpmViewUnitSnapshot?: number;
    cpmCapViewsSnapshot?: number | null;
    cpmTiersSnapshot?: unknown;
    cpmModeSnapshot?: string;
    cpmMinViewsSnapshot?: number | null;
    tierEvaluationModeSnapshot?: string;
    campaign?: Record<string, unknown> | null;
  } = {},
) {
  _ppSeq += 1;
  return {
    id: opts.id ?? `pp-${_ppSeq}`,
    platform: opts.platform ?? "instagram",
    viewCount,
    mediaUrl: null,
    postedAt: opts.postedAt ?? IN_WINDOW,
    excludeFromEarnings: opts.excludeFromEarnings ?? false,
    markedIrrelevantAt: opts.markedIrrelevantAt ?? null,
    paymentPerVideoSnapshot: opts.paymentPerVideoSnapshot ?? null,
    basePayMinViewsSnapshot: opts.basePayMinViewsSnapshot ?? 0,
    viewBonusesSnapshot: opts.viewBonusesSnapshot ?? null,
    viewBonusModeSnapshot: opts.viewBonusModeSnapshot ?? "REPLACE",
    cpmRateSnapshot: opts.cpmRateSnapshot ?? null,
    cpmViewUnitSnapshot: opts.cpmViewUnitSnapshot ?? 1000,
    cpmCapViewsSnapshot: opts.cpmCapViewsSnapshot ?? null,
    cpmTiersSnapshot: opts.cpmTiersSnapshot ?? null,
    cpmModeSnapshot: opts.cpmModeSnapshot ?? "ADD",
    cpmMinViewsSnapshot: opts.cpmMinViewsSnapshot ?? null,
    tierEvaluationModeSnapshot: opts.tierEvaluationModeSnapshot ?? "PER_VIDEO",
    manualEarningsOverride:
      opts.manualEarningsOverride != null
        ? new Prisma.Decimal(opts.manualEarningsOverride)
        : null,
    overrideSource: opts.overrideSource ?? null,
    unifiedVideoLink: opts.unifiedVideoId
      ? { unifiedVideoId: opts.unifiedVideoId }
      : null,
    connectedAccount: { userId, campaign: opts.campaign ?? null },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.payCycleEntry.upsert.mockResolvedValue({});
  mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
    _sum: { totalPay: new Prisma.Decimal(0) },
  });
  mockPrisma.payCycle.update.mockResolvedValue({});
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("createPayCycle with CUSTOM frequency", () => {
  it("persists the CUSTOM frequency and the explicit window on the row", async () => {
    mockPrisma.payCycle.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: "pc-custom",
        ...data,
      }),
    );

    await createPayCycle({
      campaignId: "camp-1",
      brandId: "brand-1",
      frequency: "CUSTOM",
      periodStart: CUSTOM_START,
      periodEnd: CUSTOM_END,
    });

    expect(mockPrisma.payCycle.create).toHaveBeenCalledTimes(1);
    const { data } = mockPrisma.payCycle.create.mock.calls[0][0];
    expect(data.frequency).toBe("CUSTOM");
    expect(data.periodStart).toEqual(CUSTOM_START);
    expect(data.periodEnd).toEqual(CUSTOM_END);
    expect(data.status).toBe("OPEN");
  });
});

describe("calculatePayCycleEntries on a CUSTOM-window cycle", () => {
  it("queries posts with the ROW's window (gte start, EXCLUSIVE lt end) and pays them", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "pc-custom",
      campaignId: "camp-1",
      brandId: "brand-1",
      frequency: "CUSTOM",
      periodStart: CUSTOM_START,
      periodEnd: CUSTOM_END,
      campaign: {
        paymentPerVideo: 40,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: null,
        cpmRate: null,
        cpmViewUnit: 1000,
        cpmCapViews: null,
        cpmTiers: null,
        cpmMode: "ADD",
        cpmMinViews: null,
      },
    });
    // The (mocked) DB returns the posts the window query matched — two
    // videos for one creator inside the 33-day window.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 500),
      makePlatformPost("creator-1", 800),
    ]);

    await calculatePayCycleEntries("pc-custom");

    // The window filter must come from the ROW, not from any cadence math —
    // now on the shared platformPost selector (brand attachment + detachment +
    // exclusive postedAt window).
    const query = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(query.where.connectedAccount.campaign).toEqual({ brandId: "brand-1" });
    expect(query.where.connectedAccount.disconnectedAt).toBeNull();
    expect(query.where.postedAt).toEqual({
      gte: CUSTOM_START,
      lt: CUSTOM_END,
    });

    // And the entries accrue exactly like a preset cycle: 2 videos * $40.
    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledTimes(1);
    const upsert = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsert.create.creatorId).toBe("creator-1");
    expect(upsert.create.videoCount).toBe(2);
    expect(upsert.create.totalViews).toBe(1300);
    expect(money(upsert.create.basePay)).toBe(80);
    expect(money(upsert.create.totalPay)).toBe(80);
  });
});
