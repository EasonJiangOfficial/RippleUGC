/**
 * Per-video pay averages behind the Money Lost estimate: Ripple's average
 * (last fallback) and a creator's prior per-deal sums. Same per-row rule as
 * GET /api/finances; unknown and unpayable rows out; one clip counts once.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { platformPost: { findMany } } }));

import {
  averagePayPerVideo,
  getPlatformAvgPerVideo,
  priorPayByDeal,
  resetPlatformAvgCache,
  sumPayByKey,
  type RateRow,
} from "@/lib/finances/platform-rate";

let seq = 0;
function row(p: Partial<RateRow> = {}): RateRow {
  seq += 1;
  return {
    id: `pp-${seq}`,
    platform: "TIKTOK",
    permalinkUrl: null,
    connectedAccountId: `acct-${seq}`,
    viewCount: 1000,
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    manualEarningsOverride: null,
    unifiedVideoLink: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "STACK",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    ...p,
  } as RateRow;
}

beforeEach(() => {
  findMany.mockReset();
  resetPlatformAvgCache();
});

describe("averagePayPerVideo", () => {
  it("averages base pay, overrides and CPM; skips unpayable and unknown rows", () => {
    const avg = averagePayPerVideo([
      row({ paymentPerVideoSnapshot: 10 as never }),
      row({ manualEarningsOverride: 30 }),
      row({ cpmRateSnapshot: 2 as never, viewCount: 5000 }), // $10 CPM
      row(), // no payable component: out
      row({ paymentPerVideoSnapshot: 10 as never, basePayMinViewsSnapshot: 500, viewCount: 0 }), // unknown: out
      row({ paymentPerVideoSnapshot: 10 as never, basePayMinViewsSnapshot: 5000, viewCount: 100 }), // known $0: in
    ]);
    expect(avg).toBe(12.5); // (10 + 30 + 10 + 0) / 4
  });

  it("is null with nothing to average", () => {
    expect(averagePayPerVideo([])).toBeNull();
    expect(averagePayPerVideo([row()])).toBeNull();
  });

  it("counts a cross-rail copy and a cross-platform group once each", () => {
    const link = "https://www.tiktok.com/@a/video/1";
    const avg = averagePayPerVideo([
      // Same clip on two rails: one video.
      row({ permalinkUrl: link, connectedAccountId: "partner", paymentPerVideoSnapshot: 10 as never }),
      row({ permalinkUrl: link, connectedAccountId: "pfm", paymentPerVideoSnapshot: 10 as never }),
      // One UnifiedVideo on two platforms: one video, priced on the best row.
      row({ unifiedVideoLink: { unifiedVideoId: "uv" }, paymentPerVideoSnapshot: 60 as never, viewCount: 900 }),
      row({ unifiedVideoLink: { unifiedVideoId: "uv" }, platform: "INSTAGRAM", paymentPerVideoSnapshot: 60 as never, viewCount: 100 }),
      row({ unifiedVideoLink: { unifiedVideoId: "uv" }, platform: "YOUTUBE", paymentPerVideoSnapshot: 60 as never, viewCount: 50 }),
    ]);
    expect(avg).toBe(35); // (10 + 60) / 2, not (10 + 10 + 60 x 3) / 5 = 40
  });
});

describe("sumPayByKey", () => {
  it("buckets by key and skips rows with no key", () => {
    const sums = sumPayByKey(
      [
        row({ connectedAccountId: "a", paymentPerVideoSnapshot: 5 as never }),
        row({ connectedAccountId: "a", paymentPerVideoSnapshot: 7 as never }),
        row({ connectedAccountId: "b", manualEarningsOverride: 3 }),
        row({ connectedAccountId: "gone", paymentPerVideoSnapshot: 100 as never }),
      ],
      (r) => (r.connectedAccountId === "gone" ? null : `deal-${r.connectedAccountId}`),
    );
    expect(Object.fromEntries(sums)).toEqual({
      "deal-a": { sum: 12, n: 2 },
      "deal-b": { sum: 3, n: 1 },
    });
  });
});

describe("getPlatformAvgPerVideo", () => {
  it("reads once for concurrent callers, bounds the read, and caches", async () => {
    let release: (rows: RateRow[]) => void = () => {};
    findMany.mockReturnValue(new Promise((r) => (release = r)));
    const a = getPlatformAvgPerVideo();
    const b = getPlatformAvgPerVideo();
    release([row({ paymentPerVideoSnapshot: 8 as never })]);
    expect(await a).toBe(8);
    expect(await b).toBe(8);
    expect(await getPlatformAvgPerVideo()).toBe(8);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0]).toMatchObject({ take: expect.any(Number) });
  });

  it("returns null on a failed read, and does not cache the failure", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    findMany.mockRejectedValueOnce(new Error("timeout"));
    expect(await getPlatformAvgPerVideo()).toBeNull();
    findMany.mockResolvedValueOnce([row({ paymentPerVideoSnapshot: 4 as never })]);
    expect(await getPlatformAvgPerVideo()).toBe(4);
    err.mockRestore();
  });
});

describe("priorPayByDeal", () => {
  const fallback = {
    paymentPerVideo: 6,
    basePayMinViews: 0,
    viewBonuses: [],
    viewBonusMode: "STACK",
    cpmRatePerUnit: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: [],
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
  } as const;

  it("sums each deal's clips before the cutoff, legacy rows at the deal's rate", async () => {
    findMany.mockResolvedValue([
      row({ connectedAccountId: "acct-x", paymentPerVideoSnapshot: 10 as never }),
      row({ connectedAccountId: "acct-x" }), // legacy: deal fallback $6
    ]);
    const before = new Date("2026-07-03T00:00:00Z");
    const out = await priorPayByDeal({
      accountToDeal: new Map([["acct-x", { id: "deal-x", fallback: { ...fallback, viewBonuses: [], cpmTiers: [] } }]]),
      before,
    });
    expect(out).toEqual({ "deal-x": { sum: 16, n: 2 } });
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      connectedAccountId: { in: ["acct-x"] },
      postedAt: { lt: before },
    });
  });

  it("is null when the read fails", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    findMany.mockRejectedValue(new Error("boom"));
    const out = await priorPayByDeal({
      accountToDeal: new Map([["acct-x", { id: "deal-x", fallback: { ...fallback, viewBonuses: [], cpmTiers: [] } }]]),
      before: new Date(),
    });
    expect(out).toBeNull();
    err.mockRestore();
  });
});
