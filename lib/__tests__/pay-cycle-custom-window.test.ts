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
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        id: "sp-1",
        userId: "creator-1",
        targets: [
          { viewCount: 500, platformPostId: null, connectedAccountId: "a-1" },
        ],
      },
      {
        id: "sp-2",
        userId: "creator-1",
        targets: [
          { viewCount: 800, platformPostId: null, connectedAccountId: "a-1" },
        ],
      },
    ]);

    await calculatePayCycleEntries("pc-custom");

    // The window filter must come from the ROW, not from any cadence math.
    const query = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(query.where.campaign).toEqual({ brandId: "brand-1" });
    expect(query.where.targets.some.publishedAt).toEqual({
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
