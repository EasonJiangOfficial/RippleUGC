import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock (hoisted for vi.mock) ──────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    trendVideo: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  hoursSince,
  engagementVelocity,
  recencyDecay,
  trendScore,
  trendDirection,
  computeTrendStats,
  rankFormatsForNiche,
  type MetricSample,
} from "@/lib/inspiration/trends";

beforeEach(() => {
  vi.clearAllMocks();
});

const NOW = new Date("2026-05-21T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

describe("hoursSince", () => {
  it("computes whole hours between two instants", () => {
    expect(hoursSince(hoursAgo(10), NOW)).toBeCloseTo(10, 5);
  });

  it("clamps to a minimum of 1 hour for very fresh videos", () => {
    expect(hoursSince(hoursAgo(0.1), NOW)).toBe(1);
  });
});

describe("engagementVelocity", () => {
  it("is views divided by hours since posted", () => {
    // 100k views, posted 10h ago → 10k views/hour.
    expect(engagementVelocity(100_000, hoursAgo(10), NOW)).toBeCloseTo(10_000, 0);
  });

  it("treats negative view counts as zero", () => {
    expect(engagementVelocity(-50, hoursAgo(5), NOW)).toBe(0);
  });

  it("ranks a fresh fast-mover above an old viral video", () => {
    const freshFastMover = engagementVelocity(100_000, hoursAgo(10), NOW);
    const oldViral = engagementVelocity(1_000_000, hoursAgo(4380), NOW); // ~6mo
    expect(freshFastMover).toBeGreaterThan(oldViral);
  });
});

describe("recencyDecay", () => {
  it("is ~1.0 for a brand-new video", () => {
    expect(recencyDecay(hoursAgo(1), NOW)).toBeGreaterThan(0.98);
  });

  it("is exactly 0.5 at one half-life (72h)", () => {
    expect(recencyDecay(hoursAgo(72), NOW)).toBeCloseTo(0.5, 5);
  });

  it("is 0.25 at two half-lives (144h)", () => {
    expect(recencyDecay(hoursAgo(144), NOW)).toBeCloseTo(0.25, 5);
  });
});

describe("trendScore", () => {
  it("is velocity times recency decay", () => {
    const v = engagementVelocity(100_000, hoursAgo(10), NOW);
    const d = recencyDecay(hoursAgo(10), NOW);
    expect(trendScore(100_000, hoursAgo(10), NOW)).toBeCloseTo(v * d, 5);
  });

  it("penalises an old video even if its raw velocity is decent", () => {
    const fresh = trendScore(50_000, hoursAgo(5), NOW);
    const stale = trendScore(50_000, hoursAgo(200), NOW);
    expect(fresh).toBeGreaterThan(stale);
  });
});

describe("trendDirection", () => {
  it("returns steady with fewer than two samples", () => {
    expect(trendDirection(hoursAgo(10), [])).toBe("steady");
    expect(
      trendDirection(hoursAgo(10), [
        { viewCount: 100, capturedAt: hoursAgo(5) },
      ]),
    ).toBe("steady");
  });

  it("detects a rising trend when later velocity exceeds earlier", () => {
    // Interval 1: 1000 views over 1h = 1000/h. Interval 2: 5000 over 1h = 5000/h.
    const samples: MetricSample[] = [
      { viewCount: 1_000, capturedAt: hoursAgo(3) },
      { viewCount: 2_000, capturedAt: hoursAgo(2) },
      { viewCount: 7_000, capturedAt: hoursAgo(1) },
    ];
    expect(trendDirection(hoursAgo(10), samples)).toBe("rising");
  });

  it("detects a played-out trend when later velocity drops", () => {
    const samples: MetricSample[] = [
      { viewCount: 1_000, capturedAt: hoursAgo(3) },
      { viewCount: 6_000, capturedAt: hoursAgo(2) }, // +5000/h
      { viewCount: 6_200, capturedAt: hoursAgo(1) }, // +200/h
    ];
    expect(trendDirection(hoursAgo(10), samples)).toBe("played-out");
  });

  it("returns steady when velocity barely changes", () => {
    const samples: MetricSample[] = [
      { viewCount: 1_000, capturedAt: hoursAgo(3) },
      { viewCount: 2_000, capturedAt: hoursAgo(2) }, // +1000/h
      { viewCount: 3_050, capturedAt: hoursAgo(1) }, // +1050/h (within 15%)
    ];
    expect(trendDirection(hoursAgo(10), samples)).toBe("steady");
  });

  it("sorts unsorted samples before analysing", () => {
    const samples: MetricSample[] = [
      { viewCount: 7_000, capturedAt: hoursAgo(1) },
      { viewCount: 1_000, capturedAt: hoursAgo(3) },
      { viewCount: 2_000, capturedAt: hoursAgo(2) },
    ];
    expect(trendDirection(hoursAgo(10), samples)).toBe("rising");
  });
});

describe("computeTrendStats", () => {
  it("bundles velocity, trendScore, direction and age", () => {
    const stats = computeTrendStats(
      60_000,
      hoursAgo(6),
      [
        { viewCount: 10_000, capturedAt: hoursAgo(4) },
        { viewCount: 60_000, capturedAt: hoursAgo(1) },
      ],
      NOW,
    );
    expect(stats.velocity).toBeCloseTo(10_000, 0);
    expect(stats.ageHours).toBeCloseTo(6, 5);
    expect(stats.trendScore).toBeGreaterThan(0);
    expect(["rising", "played-out", "steady"]).toContain(stats.direction);
  });
});

describe("rankFormatsForNiche", () => {
  it("ranks formats by mean trendScore and drops sparse formats", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      { format: "POV hook", viewCount: 100_000, postedAt: hoursAgo(5) },
      { format: "POV hook", viewCount: 120_000, postedAt: hoursAgo(6) },
      { format: "Storytime", viewCount: 5_000, postedAt: hoursAgo(8) },
      { format: "Storytime", viewCount: 6_000, postedAt: hoursAgo(9) },
      { format: "Loner format", viewCount: 999_999, postedAt: hoursAgo(2) },
    ]);

    const rankings = await rankFormatsForNiche("niche1", {
      minVideos: 2,
      now: NOW,
    });

    // "Loner format" has only one video → dropped by minVideos.
    expect(rankings.map((r) => r.format)).toEqual(["POV hook", "Storytime"]);
    expect(rankings[0].meanTrendScore).toBeGreaterThan(
      rankings[1].meanTrendScore,
    );
    expect(rankings[0].videoCount).toBe(2);
  });

  it("returns an empty list when there are no videos", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([]);
    const rankings = await rankFormatsForNiche("niche1", { now: NOW });
    expect(rankings).toEqual([]);
  });
});
