/**
 * Fence-post contract for the capture-anchored snapshot (test 3).
 *
 * calculateLivePayCycleOwedEntries counts posts with `postedAt in [gte, lt)` —
 * the upper bound is EXCLUSIVE. When a capture-anchored snapshot sets
 * target.periodEnd = next.periodStart = captureTime, a post at EXACTLY
 * captureTime must be EXCLUDED from the target window (lt) and INCLUDED by the
 * next window (gte) — counted in exactly one cycle. A post one second earlier is
 * included in the target.
 *
 * The prisma mock here FAITHFULLY applies the postedAt operators it is given, so
 * flipping the code's `lt`→`lte` (mutation smoke b) actually lets the boundary
 * post leak into the target and turns the count assertions RED.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    platformPost: { findMany: vi.fn() },
    // Durable pay claims (owner ruling 2026-08-13): the shared resolver reads
    // this to exclude already-paid identities. Empty = nothing claimed, so this
    // fence-post test still measures pure window arithmetic.
    payCycleVideoClaim: { findMany: vi.fn(async () => []) },
  },
  store: [] as Array<{ postedAt: Date }>,
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { calculateLivePayCycleOwedEntries } from "@/lib/pay-cycle-service";
import type { VideoEarningsCampaign } from "@/lib/video-earnings";

// paymentPerVideo is a Prisma.Decimal on the real type; the earnings math
// coerces number|Decimal, so a plain number is faithful at runtime — cast to
// satisfy the compile-time shape without changing behavior.
const CAMPAIGN = {
  id: "camp-1",
  paymentPerVideo: 25,
  basePayMinViews: 0,
  viewBonuses: [],
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  cpmMinViews: null,
} as unknown as VideoEarningsCampaign;

const CAPTURE = new Date("2026-07-10T15:00:00.000Z");
const BEFORE = new Date(CAPTURE.getTime() - 1000); // captureTime - 1s
const AFTER = new Date(CAPTURE.getTime() + 3_600_000); // captureTime + 1h
const START = new Date("2026-06-30T00:00:00.000Z");
const LATER_END = new Date("2026-07-20T00:00:00.000Z");

function ppRow(postedAt: Date, id: string) {
  return {
    id,
    platform: "TIKTOK",
    viewCount: 1000,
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
    manualEarningsOverride: null,
    unifiedVideoLink: null,
    connectedAccount: { userId: "creator-a", campaign: CAMPAIGN },
  };
}

const ALL = [
  ppRow(BEFORE, "pp-before"),
  ppRow(CAPTURE, "pp-at"),
  ppRow(AFTER, "pp-after"),
];

beforeEach(() => {
  vi.clearAllMocks();
  // Faithfully honor whichever postedAt operators the code passes.
  mocks.prisma.platformPost.findMany.mockImplementation(
    async ({ where }: { where: { postedAt?: Record<string, Date> } }) => {
      const pa = where.postedAt ?? {};
      return ALL.filter((r) => {
        const t = r.postedAt.getTime();
        if (pa.gte && t < pa.gte.getTime()) return false;
        if (pa.gt && t <= pa.gt.getTime()) return false;
        if (pa.lt && t >= pa.lt.getTime()) return false;
        if (pa.lte && t > pa.lte.getTime()) return false;
        return true;
      });
    },
  );
});

describe("calculateLivePayCycleOwedEntries — exclusive upper-bound fence (test 3)", () => {
  it("target window [start, captureTime) counts the -1s post but EXCLUDES the post at exactly captureTime", async () => {
    const entries = await calculateLivePayCycleOwedEntries({
      brandId: "brand-1",
      periodStart: START,
      periodEnd: CAPTURE,
      campaign: CAMPAIGN,
    });
    const a = entries.get("creator-a");
    // Only pp-before qualifies → 1 video, $25. pp-at is excluded (lt), pp-after out.
    expect(a?.videoCount).toBe(1);
    expect(a?.totalPay).toBe(25);
    // The query used gte:start / lt:captureTime (exclusive upper).
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          postedAt: { gte: START, lt: CAPTURE },
        }),
      }),
    );
  });

  it("next window [captureTime, laterEnd) INCLUDES the post at exactly captureTime (gte) and pp-after", async () => {
    const entries = await calculateLivePayCycleOwedEntries({
      brandId: "brand-1",
      periodStart: CAPTURE,
      periodEnd: LATER_END,
      campaign: CAMPAIGN,
    });
    const a = entries.get("creator-a");
    // pp-at (gte boundary) + pp-after → 2 videos, $50. pp-before excluded.
    expect(a?.videoCount).toBe(2);
    expect(a?.totalPay).toBe(50);
  });
});
