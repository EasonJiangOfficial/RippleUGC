/**
 * Tests for the pure top-video picker (`lib/portfolio/live-examples.ts`).
 *
 * The pick rules are load-bearing product behaviour (fair brand spread,
 * UnifiedVideo dedup) — every scenario below is HAND-CHECKED: the expected
 * arrays were worked out on paper from the documented rules, not generated
 * from the implementation.
 */
import { describe, it, expect } from "vitest";
import {
  pickTopLiveExamples,
  formatViewsDisplay,
  buildLiveExamplesUrl,
  LIVE_EXAMPLES_MAX,
  type LiveExampleCandidate,
} from "@/lib/portfolio/live-examples";

function candidate(
  overrides: Partial<LiveExampleCandidate> & { postId: string },
): LiveExampleCandidate {
  return {
    platform: "INSTAGRAM",
    viewCount: 1000,
    thumbnailUrl: `https://cdn.example.com/${overrides.postId}.jpg`,
    caption: null,
    postedAt: new Date("2026-06-01T00:00:00.000Z"),
    markedIrrelevant: false,
    unifiedVideoId: null,
    brandKey: null,
    brandName: null,
    ...overrides,
  };
}

describe("formatViewsDisplay", () => {
  it("formats compactly", () => {
    expect(formatViewsDisplay(950)).toBe("950");
    expect(formatViewsDisplay(1_000)).toBe("1K");
    expect(formatViewsDisplay(880_000)).toBe("880K");
    expect(formatViewsDisplay(1_234_567)).toBe("1.2M");
    expect(formatViewsDisplay(2_000_000_000)).toBe("2B");
  });
});

describe("buildLiveExamplesUrl", () => {
  it("builds the public live URL off the base", () => {
    expect(buildLiveExamplesUrl("a".repeat(32), "https://rippleugc.com")).toBe(
      `https://rippleugc.com/api/portfolio/live/${"a".repeat(32)}`,
    );
  });

  it("strips trailing slashes from the base", () => {
    expect(buildLiveExamplesUrl("ff00", "https://x.test///")).toBe(
      "https://x.test/api/portfolio/live/ff00",
    );
  });
});

describe("pickTopLiveExamples — eligibility filters", () => {
  it("drops zero-view, thumbnail-less, irrelevant and off-platform posts", () => {
    const picks = pickTopLiveExamples([
      candidate({ postId: "ok", viewCount: 10 }),
      candidate({ postId: "zero", viewCount: 0 }),
      candidate({ postId: "nothumb", thumbnailUrl: null }),
      candidate({ postId: "emptythumb", thumbnailUrl: "" }),
      candidate({ postId: "disowned", markedIrrelevant: true }),
      candidate({ postId: "yt", platform: "YOUTUBE" }),
      candidate({ postId: "fb", platform: "FACEBOOK" }),
    ]);
    expect(picks.map((p) => p.postId)).toEqual(["ok"]);
  });
});

describe("pickTopLiveExamples — UnifiedVideo dedup", () => {
  it("keeps only the highest-viewed post per unified group (views NOT summed)", () => {
    // Same clip on IG (5k views) and TikTok (12k views) → ONE tile, the
    // TikTok one, showing 12K (not 17K).
    const picks = pickTopLiveExamples([
      candidate({
        postId: "ig",
        platform: "INSTAGRAM",
        viewCount: 5_000,
        unifiedVideoId: "uv1",
      }),
      candidate({
        postId: "tt",
        platform: "TIKTOK",
        viewCount: 12_000,
        unifiedVideoId: "uv1",
      }),
    ]);
    expect(picks).toHaveLength(1);
    expect(picks[0].postId).toBe("tt");
    expect(picks[0].platform).toBe("TIKTOK");
    expect(picks[0].views).toBe(12_000);
    expect(picks[0].viewsDisplay).toBe("12K");
  });

  it("breaks view ties inside a group by newer postedAt", () => {
    const picks = pickTopLiveExamples([
      candidate({
        postId: "old",
        viewCount: 100,
        unifiedVideoId: "uv1",
        postedAt: new Date("2026-01-01T00:00:00.000Z"),
      }),
      candidate({
        postId: "new",
        viewCount: 100,
        unifiedVideoId: "uv1",
        postedAt: new Date("2026-05-01T00:00:00.000Z"),
      }),
    ]);
    expect(picks.map((p) => p.postId)).toEqual(["new"]);
  });

  it("dedups a unified group SPANNING brand buckets before the spread (hand-checked)", () => {
    // The candidate pool is now built per brand bucket, so a clip cross-
    // posted across two brands' accounts arrives in the union TWICE — once
    // per bucket. Dedup keys on the unified group id alone (not the brand),
    // so the group collapses to its best post, attributed to THAT post's
    // brand, and never renders two tiles.
    //
    // Candidates: uv1 on brand A (100k) and brand B (120k); plus a2 (80k).
    // Dedup → reps: uv1→bB(120k, brand B), a2(80k, brand A).
    // Buckets: B(120k) → A(80k). Round 0: bB, a2. Display: bB, a2.
    const picks = pickTopLiveExamples([
      candidate({
        postId: "aA",
        viewCount: 100_000,
        unifiedVideoId: "uv1",
        brandKey: "A",
        brandName: "Acme",
      }),
      candidate({
        postId: "bB",
        platform: "TIKTOK",
        viewCount: 120_000,
        unifiedVideoId: "uv1",
        brandKey: "B",
        brandName: "Beta",
      }),
      candidate({
        postId: "a2",
        viewCount: 80_000,
        brandKey: "A",
        brandName: "Acme",
      }),
    ]);
    expect(picks.map((p) => p.postId)).toEqual(["bB", "a2"]);
    expect(picks[0].brand).toBe("Beta");
    expect(picks[0].views).toBe(120_000);
  });

  it("treats ungrouped posts as their own singletons", () => {
    const picks = pickTopLiveExamples([
      candidate({ postId: "a", viewCount: 10 }),
      candidate({ postId: "b", viewCount: 20 }),
    ]);
    expect(picks).toHaveLength(2);
  });
});

describe("pickTopLiveExamples — fair brand spread (hand-checked)", () => {
  it("round-robins across brands so one viral brand cannot crowd out others", () => {
    // HAND-CHECKED scenario. Brand A has the creator's 8 biggest videos,
    // brands B and C have smaller ones. Naive top-8-by-views would be all
    // A. Round-robin gives every brand its #1 before A gets its #2.
    //
    // Candidates:
    //   A: a1=800k, a2=700k, a3=600k, a4=500k, a5=400k, a6=300k, a7=200k, a8=100k
    //   B: b1=50k, b2=40k
    //   C: c1=30k
    //
    // Bucket order (by best video): A(800k) → B(50k) → C(30k).
    // Round 0: a1, b1, c1
    // Round 1: a2, b2        (C exhausted)
    // Round 2: a3            (B exhausted)
    // Round 3: a4 → 7 picks; Round 4: a5 → 8 picks (max reached).
    // Selected: {a1..a5, b1, b2, c1}; display order = views desc:
    //   a1, a2, a3, a4, a5, b1, b2, c1
    const A = (n: number, views: number) =>
      candidate({ postId: `a${n}`, viewCount: views, brandKey: "A", brandName: "Acme" });
    const picks = pickTopLiveExamples([
      A(1, 800_000),
      A(2, 700_000),
      A(3, 600_000),
      A(4, 500_000),
      A(5, 400_000),
      A(6, 300_000),
      A(7, 200_000),
      A(8, 100_000),
      candidate({ postId: "b1", viewCount: 50_000, brandKey: "B", brandName: "Beta" }),
      candidate({ postId: "b2", viewCount: 40_000, brandKey: "B", brandName: "Beta" }),
      candidate({ postId: "c1", viewCount: 30_000, brandKey: "C", brandName: "Cara" }),
    ]);
    expect(picks).toHaveLength(LIVE_EXAMPLES_MAX);
    expect(picks.map((p) => p.postId)).toEqual([
      "a1",
      "a2",
      "a3",
      "a4",
      "a5",
      "b1",
      "b2",
      "c1",
    ]);
    // Brand attribution rides along.
    expect(picks[0].brand).toBe("Acme");
    expect(picks[5].brand).toBe("Beta");
    expect(picks[7].brand).toBe("Cara");
  });

  it("buckets organic (brand-less) posts together and they compete as one bucket", () => {
    // HAND-CHECKED: organic o1=90k o2=80k, brand X x1=100k x2=95k.
    // Buckets: X(100k) → organic(90k).
    // Round 0: x1, o1. Round 1: x2, o2. → all four picked (max 8).
    // Display order: x1(100k), x2(95k), o1(90k), o2(80k).
    const picks = pickTopLiveExamples([
      candidate({ postId: "o1", viewCount: 90_000 }),
      candidate({ postId: "o2", viewCount: 80_000 }),
      candidate({ postId: "x1", viewCount: 100_000, brandKey: "X", brandName: "Xan" }),
      candidate({ postId: "x2", viewCount: 95_000, brandKey: "X", brandName: "Xan" }),
    ]);
    expect(picks.map((p) => p.postId)).toEqual(["x1", "x2", "o1", "o2"]);
    expect(picks[2].brand).toBeNull();
  });

  it("single-brand creators just get their top N", () => {
    const cands = Array.from({ length: 12 }, (_, i) =>
      candidate({
        postId: `p${String(i).padStart(2, "0")}`,
        viewCount: (12 - i) * 1000,
        brandKey: "only",
        brandName: "Only",
      }),
    );
    const picks = pickTopLiveExamples(cands);
    expect(picks).toHaveLength(8);
    expect(picks.map((p) => p.postId)).toEqual([
      "p00",
      "p01",
      "p02",
      "p03",
      "p04",
      "p05",
      "p06",
      "p07",
    ]);
  });

  it("respects a custom max", () => {
    const picks = pickTopLiveExamples(
      [
        candidate({ postId: "a", viewCount: 3 }),
        candidate({ postId: "b", viewCount: 2 }),
        candidate({ postId: "c", viewCount: 1 }),
      ],
      2,
    );
    expect(picks.map((p) => p.postId)).toEqual(["a", "b"]);
  });
});

describe("pickTopLiveExamples — output shape", () => {
  it("is money-free and display-ready", () => {
    const [pick] = pickTopLiveExamples([
      candidate({
        postId: "p1",
        viewCount: 1_200_000,
        caption: "GRWM for launch day",
        brandKey: "b",
        brandName: "Brandy",
        postedAt: "2026-06-01T12:00:00.000Z",
      }),
    ]);
    expect(pick).toEqual({
      postId: "p1",
      platform: "INSTAGRAM",
      views: 1_200_000,
      viewsDisplay: "1.2M",
      thumbnailUrl: "https://cdn.example.com/p1.jpg",
      caption: "GRWM for launch day",
      postedAt: "2026-06-01T12:00:00.000Z",
      brand: "Brandy",
    });
    // No payment-shaped keys can ever leak — the type carries none.
    const keys = Object.keys(pick).join(",");
    expect(keys).not.toMatch(/pay|earn|cpm|amount|rate|snapshot/i);
  });
});
