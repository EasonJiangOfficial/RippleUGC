/**
 * Stack 2 — pay-cycle compute core: per-creator retainer + COMBINED view
 * aggregation (exact-dollar mutation pins, mocked-prisma harness mirroring
 * lib/__tests__/pay-cycle-service.test.ts).
 *
 * Retainer rulings (owner):
 *  - Fixed per-creator-per-cycle amount (Campaign.retainerEnabled/-Amount).
 *  - EVERY active roster member (BrandMembership at compute time) earns it —
 *    including creators with ZERO posted videos in the period.
 *  - No proration; composes ADDITIVELY with video earnings; enters at cycle
 *    aggregation only and flows through the same PayCycleEntry rows.
 *  - Campaigns without a retainer are byte-identical to today (the roster is
 *    not even queried).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockPrisma = vi.hoisted(() => ({
  payCycle: {
    findUnique: vi.fn(),
    update: vi.fn(),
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
  brandMembership: {
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  calculatePayCycleEntries,
  calculateLivePayCycleOwedEntries,
} from "@/lib/pay-cycle-service";

function money(value: unknown): number {
  if (value instanceof Prisma.Decimal) return value.toNumber();
  if (typeof value === "number") return value;
  throw new Error(`Expected a Decimal or number, got ${typeof value}`);
}

function makeCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: "camp-1",
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: null,
    ...overrides,
  };
}

function makePayCycle(
  campaign: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: "pc-1",
    campaignId: "camp-1",
    brandId: "brand-1",
    periodStart: new Date("2026-01-01"),
    periodEnd: new Date("2026-01-07"),
    campaign,
    ...overrides,
  };
}

let _postIdSeq = 0;
/**
 * ONE video for `userId`, present on `viewCounts.length` platforms.
 *
 * POST-SEAM SHAPE (PR #879): the pay-cycle compute core no longer reads
 * `ScheduledPost.targets` — it reads `PlatformPost` rows through the shared
 * `selectPayCycleVideoGroupRows`. A multi-platform video is therefore N
 * PlatformPost rows that share ONE parent ScheduledPost id, which is the `s:`
 * canonical pay identity that collapses them back into a SINGLE paid video.
 * Only the fixture SHAPE moved; every dollar assertion below is unchanged.
 *
 * All rate-snapshot columns are null so `resolveRowRate` reports "no snapshot"
 * and falls back to the cycle campaign — which is what these tests configure
 * (paymentPerVideo / basePayMinViews / viewAggregationMode live on the campaign).
 */
function makePost(userId: string, viewCounts: (number | null)[]) {
  _postIdSeq += 1;
  const scheduledPostId = `sp-${_postIdSeq}`;
  return viewCounts.map((v, i) => ({
    id: `pp-${_postIdSeq}-${i}`,
    platform: "instagram",
    viewCount: v ?? 0,
    mediaUrl: null,
    // Inside the cycle window [2026-01-01, 2026-01-07).
    postedAt: new Date("2026-01-03"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: null,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: null,
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: null,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: null,
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: null,
    manualEarningsOverride: null,
    overrideSource: null,
    unifiedVideoLink: null,
    scheduledPostTarget: { scheduledPostId },
    connectedAccount: { userId, campaign: null },
  }));
}

/** Collect the per-creator upserted entry values keyed by creatorId. */
function upsertedEntries(): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const call of mockPrisma.payCycleEntry.upsert.mock.calls) {
    const create = (call[0] as { create: Record<string, unknown> }).create;
    map.set(create.creatorId as string, create);
  }
  return map;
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
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
});

describe("retainer at pay-cycle aggregation", () => {
  it("pays a ZERO-post roster member the full retainer, and adds it on top of a posting member's video pay", async () => {
    const campaign = makeCampaign({
      retainerEnabled: true,
      retainerAmount: 100,
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // c1 posted one video ($25 base); c2 posted NOTHING but is a member.
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [500]));
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "c1" },
      { creatorId: "c2" },
    ]);

    await calculatePayCycleEntries("pc-1");

    const entries = upsertedEntries();
    const c1 = entries.get("c1")!;
    expect(money(c1.retainerPay)).toBe(100);
    expect(money(c1.basePay)).toBe(25);
    // Additive composition: video pay + retainer.
    expect(money(c1.totalPay)).toBe(125);
    expect(c1.videoCount).toBe(1);

    const c2 = entries.get("c2")!;
    expect(c2.videoCount).toBe(0);
    expect(c2.totalViews).toBe(0);
    expect(money(c2.basePay)).toBe(0);
    expect(money(c2.retainerPay)).toBe(100);
    expect(money(c2.totalPay)).toBe(100);
  });

  it("no-retainer campaigns are byte-identical to today and never query the roster", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(makeCampaign()),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [500]));

    await calculatePayCycleEntries("pc-1");

    const entries = upsertedEntries();
    expect(money(entries.get("c1")!.totalPay)).toBe(25);
    expect(money(entries.get("c1")!.retainerPay ?? 0)).toBe(0);
    expect(entries.size).toBe(1);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("retainerEnabled with a null/zero amount pays nothing extra (lane inactive)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(makeCampaign({ retainerEnabled: true, retainerAmount: null })),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [500]));
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "c1" },
      { creatorId: "c2" },
    ]);

    await calculatePayCycleEntries("pc-1");

    const entries = upsertedEntries();
    expect(money(entries.get("c1")!.totalPay)).toBe(25);
    expect(entries.has("c2")).toBe(false);
  });

  it("never mints a retainer entry for the brand itself (self-payment guard)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(
        makeCampaign({ retainerEnabled: true, retainerAmount: 50 }),
      ),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "brand-1" },
      { creatorId: "c1" },
    ]);

    await calculatePayCycleEntries("pc-1");

    const entries = upsertedEntries();
    expect(entries.has("brand-1")).toBe(false);
    expect(money(entries.get("c1")!.totalPay)).toBe(50);
  });

  it("live owed entries include the retainer for zero-post members (payments-page parity)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "c1" },
    ]);

    const entries = await calculateLivePayCycleOwedEntries({
      brandId: "brand-1",
      periodStart: new Date("2026-01-01"),
      periodEnd: new Date("2026-01-07"),
      campaign: makeCampaign({
        retainerEnabled: true,
        retainerAmount: 100,
      }) as never,
    });

    const c1 = entries.get("c1")!;
    expect(c1.videoCount).toBe(0);
    expect(c1.retainerPay).toBe(100);
    expect(c1.totalPay).toBe(100);
  });
});

describe("pay-cycle COMBINED view aggregation", () => {
  it("exact dollars: a 600+600 two-platform video clears a 1000-view base gate ONLY under COMBINED", async () => {
    const gatedCampaign = (mode: string) =>
      makeCampaign({
        paymentPerVideo: 10,
        basePayMinViews: 1000,
        viewAggregationMode: mode,
      });

    // HIGHEST: best platform 600 < 1000 → $0.
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(gatedCampaign("HIGHEST")),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [600, 600]));
    await calculatePayCycleEntries("pc-1");
    expect(money(upsertedEntries().get("c1")!.totalPay)).toBe(0);

    // COMBINED: 600+600 = 1200 ≥ 1000 → $10. Views total reports 1200.
    vi.clearAllMocks();
    mockPrisma.payCycleEntry.upsert.mockResolvedValue({});
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
      _sum: { totalPay: new Prisma.Decimal(0) },
    });
    mockPrisma.payCycle.update.mockResolvedValue({});
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(gatedCampaign("COMBINED")),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [600, 600]));
    await calculatePayCycleEntries("pc-1");
    const entry = upsertedEntries().get("c1")!;
    expect(money(entry.totalPay)).toBe(10);
    expect(entry.totalViews).toBe(1200);
  });

  it("single-platform videos are byte-identical across modes", async () => {
    for (const mode of ["HIGHEST", "COMBINED"]) {
      vi.clearAllMocks();
      mockPrisma.payCycleEntry.upsert.mockResolvedValue({});
      mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
      mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
        _sum: { totalPay: new Prisma.Decimal(0) },
      });
      mockPrisma.payCycle.update.mockResolvedValue({});
      mockPrisma.platformPost.findMany.mockResolvedValue([]);
      mockPrisma.brandMembership.findMany.mockResolvedValue([]);
      mockPrisma.payCycle.findUnique.mockResolvedValue(
        makePayCycle(
          makeCampaign({
            paymentPerVideo: 10,
            basePayMinViews: 1000,
            viewAggregationMode: mode,
          }),
        ),
      );
      mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [1500]));
      await calculatePayCycleEntries("pc-1");
      expect(money(upsertedEntries().get("c1")!.totalPay)).toBe(10);
    }
  });
});
