/**
 * Unit tests for the pure creator-trend evaluator — the hand-computed matrix
 * from the build spec (§9.1): one fire case, one boundary non-fire, and the
 * noise-guard non-fires per alert type, plus severity/group mapping, the
 * deltaPct null rule, and UTC day-boundary determinism.
 */
import { describe, it, expect } from "vitest";
import {
  utcDaysAgo,
  deltaPct,
  computeCreatorAggregates,
  evaluateCreatorTrends,
} from "@/lib/alerts/creator-trends/evaluate";
import {
  DEFAULT_THRESHOLDS,
  RULE_CONSTANTS,
  TREND_ALERT_GROUP,
  TREND_ALERT_SEVERITY,
} from "@/lib/alerts/creator-trends/catalog";
import type {
  CreatorTrendAggregates,
  CreatorTrendAlertType,
  TrendPostInput,
} from "@/lib/alerts/creator-trends/types";

/** Fixed evaluation instant — 2026-06-10T12:00:00Z (mid-UTC-day). */
const NOW = new Date("2026-06-10T12:00:00.000Z");

/** Zeroed aggregates a test overrides per case. */
function agg(over: Partial<CreatorTrendAggregates>): CreatorTrendAggregates {
  return {
    creatorId: "creator-1",
    recentViews: 0,
    recentInteractions: 0,
    recentVideos: 0,
    priorViews: 0,
    priorViewsAtSameAge: over.priorViews ?? 0,
    priorInteractions: 0,
    priorVideos: 0,
    views30d: 0,
    videos30d: 0,
    baselinePosts28d: 0,
    streakDays: 0,
    breakoutCandidates: [],
    viralCandidates: [],
    lifetimeVideos: 0,
    lastPostedAt: new Date("2026-06-09T10:00:00.000Z"),
    ...over,
  };
}

function fired(
  over: Partial<CreatorTrendAggregates>,
): CreatorTrendAlertType[] {
  return evaluateCreatorTrends(agg(over), undefined, NOW).map(
    (c) => c.alertType,
  );
}

function candidate(
  over: Partial<CreatorTrendAggregates>,
  type: CreatorTrendAlertType,
) {
  const hit = evaluateCreatorTrends(agg(over), undefined, NOW).find(
    (c) => c.alertType === type,
  );
  expect(hit, `${type} should fire`).toBeDefined();
  return hit!;
}

/** A post helper at a given UTC day offset from NOW. */
let postSeq = 0;
function post(
  daysAgo: number,
  views: number,
  likes = 0,
  comments = 0,
  postId?: string,
): TrendPostInput {
  const d = utcDaysAgo(daysAgo, NOW);
  // Place mid-day so the post is strictly inside the UTC day.
  const postedAt = new Date(d.getTime() + 10 * 60 * 60 * 1000);
  return {
    postId: postId ?? `post-${++postSeq}`,
    viewCount: views,
    likeCount: likes,
    commentCount: comments,
    postedAt,
  };
}

// ─── MOMENTUM_DECLINE ────────────────────────────────────────────────────────

describe("MOMENTUM_DECLINE", () => {
  it("fires at prior 200 → recent 110 (ratio 0.55) with deltaPct −45", () => {
    const c = candidate(
      { priorViews: 200, priorVideos: 2, recentViews: 110, recentVideos: 1 },
      "MOMENTUM_DECLINE",
    );
    expect(c.severity).toBe("WARN");
    expect(c.period).toBe("7d");
    expect(c.cooldownDays).toBe(7);
    expect(c.context.deltaPct).toBe(-45);
    expect(c.context.recentViews).toBe(110);
    expect(c.context.priorViews).toBe(200);
    expect(c.message).toContain("45%");
    expect(c.message).toContain("200");
    expect(c.message).toContain("110");
  });

  it("does NOT fire at exactly ratio 0.6 (strict <)", () => {
    expect(
      fired({ priorViews: 200, priorVideos: 2, recentViews: 120, recentVideos: 1 }),
    ).not.toContain("MOMENTUM_DECLINE");
  });

  it("does NOT fire below the 100-view prior baseline", () => {
    expect(
      fired({ priorViews: 99, priorVideos: 2, recentViews: 10, recentVideos: 1 }),
    ).not.toContain("MOMENTUM_DECLINE");
  });

  it("does NOT fire with zero posts in the recent window", () => {
    expect(
      fired({ priorViews: 200, priorVideos: 2, recentViews: 0, recentVideos: 0 }),
    ).not.toContain("MOMENTUM_DECLINE");
  });
});

// ─── ENGAGEMENT_DECLINE ──────────────────────────────────────────────────────

describe("ENGAGEMENT_DECLINE", () => {
  it("fires at 3.0% → 1.0% (ratio 0.333) with deltaPct −67", () => {
    const c = candidate(
      {
        priorViews: 1000,
        priorInteractions: 30,
        priorVideos: 3,
        recentViews: 800,
        recentInteractions: 8,
        recentVideos: 2,
      },
      "ENGAGEMENT_DECLINE",
    );
    expect(c.severity).toBe("INFO");
    expect(c.context.deltaPct).toBe(-67);
    expect(c.context.currentRatePct).toBe(1);
    expect(c.context.priorRatePct).toBe(3);
  });

  it("does NOT fire at exactly ratio 0.5", () => {
    // prior 2.0% (1000 views / 20), current 1.0% (800 / 8) → ratio exactly 0.5
    expect(
      fired({
        priorViews: 1000,
        priorInteractions: 20,
        priorVideos: 3,
        recentViews: 800,
        recentInteractions: 8,
        recentVideos: 2,
      }),
    ).not.toContain("ENGAGEMENT_DECLINE");
  });

  it("fires on a TRUE drop to 0% — no floor on the CURRENT side", () => {
    // prior 3.0% (1000 / 30) → current 0% on a REAL 500-view recent sample.
    const c = candidate(
      {
        priorViews: 1000,
        priorInteractions: 30,
        priorVideos: 3,
        recentViews: 500,
        recentInteractions: 0,
        recentVideos: 2,
      },
      "ENGAGEMENT_DECLINE",
    );
    expect(c.context.currentRatePct).toBe(0);
    expect(c.context.priorRatePct).toBe(3);
  });

  it("fires below the old 0.5% current-rate floor (0.4% from 3.0%)", () => {
    // The floor lives on the BASELINE side only — a deep slide must fire.
    expect(
      fired({
        priorViews: 1000,
        priorInteractions: 30,
        priorVideos: 3,
        recentViews: 1000,
        recentInteractions: 4,
        recentVideos: 2,
      }),
    ).toContain("ENGAGEMENT_DECLINE");
  });

  it("does NOT fire on a tiny recent-views sample (199 < 200)", () => {
    // 0 interactions over only 199 views is noise, not a collapse.
    expect(
      fired({
        priorViews: 1000,
        priorInteractions: 30,
        priorVideos: 3,
        recentViews: 199,
        recentInteractions: 0,
        recentVideos: 1,
      }),
    ).not.toContain("ENGAGEMENT_DECLINE");
  });

  it("does NOT fire when the BASELINE rate is below the 0.5% floor", () => {
    // prior 0.4% (1000 / 4) → current 0.1%: ratio 0.25 but baseline too weak.
    expect(
      fired({
        priorViews: 1000,
        priorInteractions: 4,
        priorVideos: 3,
        recentViews: 1000,
        recentInteractions: 1,
        recentVideos: 2,
      }),
    ).not.toContain("ENGAGEMENT_DECLINE");
  });

  it("does NOT fire when prior-window views are below the 500 sample floor", () => {
    expect(
      fired({
        priorViews: 499,
        priorInteractions: 15,
        priorVideos: 3,
        recentViews: 800,
        recentInteractions: 8,
        recentVideos: 2,
      }),
    ).not.toContain("ENGAGEMENT_DECLINE");
  });
});

// ─── CADENCE_COLLAPSE ────────────────────────────────────────────────────────

describe("CADENCE_COLLAPSE", () => {
  it("fires at 4 posts/7d → 1 post/7d (ratio 4.0 > 2.5)", () => {
    const c = candidate(
      { priorVideos: 4, recentVideos: 1, lifetimeVideos: 10 },
      "CADENCE_COLLAPSE",
    );
    expect(c.severity).toBe("WARN");
    expect(c.cooldownDays).toBe(14);
    expect(c.context.priorPosts).toBe(4);
    expect(c.context.recentPosts).toBe(1);
  });

  it("does NOT fire at 4 → 2 (ratio 2.0)", () => {
    expect(
      fired({ priorVideos: 4, recentVideos: 2, lifetimeVideos: 10 }),
    ).not.toContain("CADENCE_COLLAPSE");
  });

  it("does NOT fire below the 0.28/day prior-cadence floor (1 post/7d)", () => {
    expect(
      fired({ priorVideos: 1, recentVideos: 0, lifetimeVideos: 10 }),
    ).not.toContain("CADENCE_COLLAPSE");
  });

  it("fires on a full stop (recent 0 posts, prior 4 — the ∞-ratio rule)", () => {
    expect(
      fired({ priorVideos: 4, recentVideos: 0, lifetimeVideos: 10 }),
    ).toContain("CADENCE_COLLAPSE");
  });

  it("skips creators with only 1 lifetime post", () => {
    expect(
      fired({ priorVideos: 4, recentVideos: 0, lifetimeVideos: 1 }),
    ).not.toContain("CADENCE_COLLAPSE");
  });
});

// ─── GOING_DORMANT ───────────────────────────────────────────────────────────

describe("GOING_DORMANT", () => {
  it("fires at 31 days since last post with 6 lifetime videos", () => {
    const c = candidate(
      { lastPostedAt: post(31, 0).postedAt, lifetimeVideos: 6 },
      "GOING_DORMANT",
    );
    expect(c.severity).toBe("WARN");
    expect(c.period).toBe("30d");
    expect(c.cooldownDays).toBe(30);
    expect(c.context.daysSinceLast).toBe(31);
    expect(c.message).toContain("31 days since last post");
  });

  it("does NOT fire at 29 days since last post", () => {
    expect(
      fired({ lastPostedAt: post(29, 0).postedAt, lifetimeVideos: 6 }),
    ).not.toContain("GOING_DORMANT");
  });

  // The dormancy cutoff is utcDaysAgo(activeWindowDays − 1) = utcDaysAgo(29)
  // — the SAME boundary as the 30d post window (`postedAt >= utcDaysAgo(29)`,
  // day 0 = today), so active-30d and dormant are exact complements.
  it("does NOT fire when the last post sits exactly AT the utcDaysAgo(29) cutoff instant", () => {
    expect(
      fired({ lastPostedAt: utcDaysAgo(29, NOW), lifetimeVideos: 6 }),
    ).not.toContain("GOING_DORMANT");
  });

  it("fires when the last post is 1ms BEFORE the utcDaysAgo(29) cutoff", () => {
    const justOutside = new Date(utcDaysAgo(29, NOW).getTime() - 1);
    const c = candidate(
      { lastPostedAt: justOutside, lifetimeVideos: 6 },
      "GOING_DORMANT",
    );
    expect(c.context.daysSinceLast).toBe(30);
  });

  it("boundary instants: every post is in the active-30d window XOR dormant — never neither", () => {
    const lifetime = { lifetimeVideos: 6, lastPostedAt: null as Date | null };
    const cutoff = utcDaysAgo(29, NOW);
    for (const [postedAt, expectActive] of [
      [cutoff, true], // exactly AT the cutoff → active AND inside 30d window
      [new Date(cutoff.getTime() - 1), false], // 1ms earlier → dormant AND outside
    ] as const) {
      const a = computeCreatorAggregates(
        "c1",
        [{ ...post(0, 100), postedAt }],
        { ...lifetime, lastPostedAt: postedAt },
        NOW,
      );
      const dormant = evaluateCreatorTrends(a, undefined, NOW)
        .map((c) => c.alertType)
        .includes("GOING_DORMANT");
      const inActiveWindow = a.videos30d === 1;
      expect(inActiveWindow).toBe(expectActive);
      expect(dormant).toBe(!expectActive); // complementary — no gap, no overlap
    }
  });

  it("does NOT fire below 5 lifetime videos", () => {
    expect(
      fired({ lastPostedAt: post(31, 0).postedAt, lifetimeVideos: 4 }),
    ).not.toContain("GOING_DORMANT");
  });

  it("does NOT fire for never-active accounts (lifetime 0, null lastPostedAt)", () => {
    expect(fired({ lastPostedAt: null, lifetimeVideos: 0 })).not.toContain(
      "GOING_DORMANT",
    );
  });
});

// ─── AVG_VIEWS_DECLINE ───────────────────────────────────────────────────────

describe("AVG_VIEWS_DECLINE", () => {
  it("fires at prior avg 600 → recent avg 350 (ratio 0.583)", () => {
    const c = candidate(
      {
        priorViews: 1800,
        priorVideos: 3,
        recentViews: 700,
        recentVideos: 2,
      },
      "AVG_VIEWS_DECLINE",
    );
    expect(c.severity).toBe("INFO");
    expect(c.context.currentAvgViews).toBe(350);
    expect(c.context.priorAvgViews).toBe(600);
    expect(c.context.deltaPct).toBe(-42); // round(−41.67)
  });

  it("does NOT fire at exactly ratio 0.65 (recent avg 390 vs 600)", () => {
    expect(
      fired({ priorViews: 1800, priorVideos: 3, recentViews: 780, recentVideos: 2 }),
    ).not.toContain("AVG_VIEWS_DECLINE");
  });

  it("does NOT fire below the 500 prior-avg floor", () => {
    // prior avg 499 (998/2); recent 300/1 → ratio 0.601 < 0.65 but floor blocks
    expect(
      fired({ priorViews: 998, priorVideos: 2, recentViews: 300, recentVideos: 1 }),
    ).not.toContain("AVG_VIEWS_DECLINE");
  });

  it("skips when the recent window has zero videos", () => {
    expect(
      fired({ priorViews: 1800, priorVideos: 3, recentViews: 0, recentVideos: 0 }),
    ).not.toContain("AVG_VIEWS_DECLINE");
  });
});

// ─── MOMENTUM_SURGE ──────────────────────────────────────────────────────────

describe("MOMENTUM_SURGE", () => {
  it("fires at prior 50 → recent 100 (ratio 2.0, inclusive) with deltaPct +100", () => {
    const c = candidate(
      { priorViews: 50, priorVideos: 1, recentViews: 100, recentVideos: 1 },
      "MOMENTUM_SURGE",
    );
    expect(c.severity).toBe("WIN");
    expect(c.context.deltaPct).toBe(100);
    expect(c.message).toContain("100%");
  });

  it("does NOT fire at ratio 1.98 (recent 99)", () => {
    expect(
      fired({ priorViews: 50, priorVideos: 1, recentViews: 99, recentVideos: 1 }),
    ).not.toContain("MOMENTUM_SURGE");
  });

  it("does NOT fire below the 50-view prior baseline", () => {
    expect(
      fired({ priorViews: 49, priorVideos: 1, recentViews: 200, recentVideos: 1 }),
    ).not.toContain("MOMENTUM_SURGE");
  });

  it("does NOT fire with zero posts in the recent window", () => {
    expect(
      fired({ priorViews: 50, priorVideos: 1, recentViews: 120, recentVideos: 0 }),
    ).not.toContain("MOMENTUM_SURGE");
  });
});

// ─── BREAKOUT_POST ───────────────────────────────────────────────────────────

describe("BREAKOUT_POST", () => {
  // 9 baseline posts totalling 1080 views (avg 120) + the breakout candidate.
  // `views30d` INCLUDES the candidate (as the aggregator produces it); the
  // evaluator's baseline must EXCLUDE it.
  const withBreakout = (views: number, postId = "p1") => ({
    views30d: 1080 + views,
    videos30d: 10,
    lifetimeVideos: 10,
    breakoutCandidates: [{ postId, views }],
  });

  it("fires for a 400-view post against a self-exclusive 120 avg (3.33x)", () => {
    const c = candidate(withBreakout(400), "BREAKOUT_POST");
    expect(c.severity).toBe("WIN");
    expect(c.context.postId).toBe("p1");
    expect(c.context.postViews).toBe(400);
    expect(c.context.priorAvgViews).toBe(120); // (1480 − 400) / 9 — post excluded
    expect(c.context.multiplier).toBe(3.33);
    expect(c.message).toContain("3.33x");
    expect(c.period).toBe("7d#p1"); // postId is part of the dedupe identity
  });

  it("does NOT fire at 359 views (below 3.0 × the self-exclusive 120 avg)", () => {
    expect(fired(withBreakout(359))).not.toContain("BREAKOUT_POST");
  });

  it("EXCLUDES the breakout post from its own baseline (no self-dilution)", () => {
    // 9 posts totalling 900 (avg 100) + a 350-view post. The self-INCLUSIVE
    // avg would be 1250 / 10 = 125 → threshold 375 → 350 misses. The correct
    // self-exclusive avg is 100 → threshold 300 → 350 fires at 3.5x.
    const c = candidate(
      {
        views30d: 1250,
        videos30d: 10,
        lifetimeVideos: 10,
        breakoutCandidates: [{ postId: "p1", views: 350 }],
      },
      "BREAKOUT_POST",
    );
    expect(c.context.priorAvgViews).toBe(100);
    expect(c.context.multiplier).toBe(3.5);
  });

  it("fires one alert PER breakout post — distinct period keys, no collapse", () => {
    // 8 baseline posts totalling 800 + two breakouts (3000, 2400).
    const all = evaluateCreatorTrends(
      agg({
        views30d: 800 + 3000 + 2400,
        videos30d: 10,
        lifetimeVideos: 10,
        breakoutCandidates: [
          { postId: "p1", views: 3000 },
          { postId: "p2", views: 2400 },
        ],
      }),
      undefined,
      NOW,
    ).filter((c) => c.alertType === "BREAKOUT_POST");

    expect(all).toHaveLength(2);
    expect(all.map((c) => c.period).sort()).toEqual(["7d#p1", "7d#p2"]);
    expect(all.map((c) => c.context.postId).sort()).toEqual(["p1", "p2"]);
    // Each baseline excludes only the post itself (the OTHER breakout stays).
    expect(all.find((c) => c.context.postId === "p1")!.context.priorAvgViews).toBe(
      Math.round((800 + 2400) / 9),
    );
    expect(all.find((c) => c.context.postId === "p2")!.context.priorAvgViews).toBe(
      Math.round((800 + 3000) / 9),
    );
  });

  it("does NOT fire when no post is recent enough (no candidate post)", () => {
    expect(
      fired({ views30d: 1480, videos30d: 10, lifetimeVideos: 10 }),
    ).not.toContain("BREAKOUT_POST");
  });

  it("does NOT fire when the breakout post is the only 30d post (no baseline)", () => {
    expect(
      fired({
        views30d: 400,
        videos30d: 1,
        lifetimeVideos: 10,
        breakoutCandidates: [{ postId: "p1", views: 400 }],
      }),
    ).not.toContain("BREAKOUT_POST");
  });

  it("does NOT fire below the 100 avg-views floor (self-exclusive avg 99)", () => {
    expect(
      fired({
        views30d: 891 + 400, // 9 × 99 + the candidate
        videos30d: 10,
        lifetimeVideos: 10,
        breakoutCandidates: [{ postId: "p1", views: 400 }],
      }),
    ).not.toContain("BREAKOUT_POST");
  });

  it("does NOT fire below 5 lifetime videos", () => {
    expect(
      fired({
        views30d: 480 + 400,
        videos30d: 4,
        lifetimeVideos: 4,
        breakoutCandidates: [{ postId: "p1", views: 400 }],
      }),
    ).not.toContain("BREAKOUT_POST");
  });
});

// ─── ENGAGEMENT_SURGE ────────────────────────────────────────────────────────

describe("ENGAGEMENT_SURGE", () => {
  it("fires at 1.2% → 2.0% with 250 recent views (deltaPct +67)", () => {
    const c = candidate(
      {
        priorViews: 1000,
        priorInteractions: 12,
        priorVideos: 3,
        recentViews: 250,
        recentInteractions: 5,
        recentVideos: 2,
      },
      "ENGAGEMENT_SURGE",
    );
    expect(c.severity).toBe("WIN");
    expect(c.context.deltaPct).toBe(67);
    expect(c.context.currentRatePct).toBe(2);
    expect(c.context.priorRatePct).toBe(1.2);
  });

  it("does NOT fire at current 1.7% (< 1.5 × 1.2% = 1.8%)", () => {
    expect(
      fired({
        priorViews: 1000,
        priorInteractions: 12,
        priorVideos: 3,
        recentViews: 1000,
        recentInteractions: 17,
        recentVideos: 2,
      }),
    ).not.toContain("ENGAGEMENT_SURGE");
  });

  it("does NOT fire below the 1.0% prior-rate floor (prior 0.8%)", () => {
    expect(
      fired({
        priorViews: 1000,
        priorInteractions: 8,
        priorVideos: 3,
        recentViews: 250,
        recentInteractions: 5,
        recentVideos: 2,
      }),
    ).not.toContain("ENGAGEMENT_SURGE");
  });

  it("does NOT fire below the 200 recent-view sample floor (199 views)", () => {
    expect(
      fired({
        priorViews: 1000,
        priorInteractions: 12,
        priorVideos: 3,
        recentViews: 199,
        recentInteractions: 4,
        recentVideos: 2,
      }),
    ).not.toContain("ENGAGEMENT_SURGE");
  });
});

// ─── CONSISTENCY_MILESTONE ───────────────────────────────────────────────────

describe("CONSISTENCY_MILESTONE", () => {
  it("fires at a 7-day streak on a 2.5/week baseline", () => {
    const c = candidate(
      { streakDays: 7, baselinePosts28d: 10, lifetimeVideos: 20 },
      "CONSISTENCY_MILESTONE",
    );
    expect(c.severity).toBe("INFO");
    expect(c.cooldownDays).toBe(30);
    expect(c.context.streakDays).toBe(7);
    expect(c.context.baselineWeekly).toBe(2.5);
  });

  it("does NOT fire at a 6-day streak", () => {
    expect(
      fired({ streakDays: 6, baselinePosts28d: 10, lifetimeVideos: 20 }),
    ).not.toContain("CONSISTENCY_MILESTONE");
  });

  it("does NOT fire on a 1.5/week baseline", () => {
    expect(
      fired({ streakDays: 7, baselinePosts28d: 6, lifetimeVideos: 20 }),
    ).not.toContain("CONSISTENCY_MILESTONE");
  });

  it("does NOT fire for first-time posters (zero baseline)", () => {
    expect(
      fired({ streakDays: 7, baselinePosts28d: 0, lifetimeVideos: 7 }),
    ).not.toContain("CONSISTENCY_MILESTONE");
  });
});

// ─── Severity / group mapping (R4) ───────────────────────────────────────────

describe("severity + group mapping", () => {
  it("groups the four positive types as WINS and the five negative as NEEDS_ATTENTION", () => {
    expect(TREND_ALERT_GROUP.MOMENTUM_SURGE).toBe("WINS");
    expect(TREND_ALERT_GROUP.BREAKOUT_POST).toBe("WINS");
    expect(TREND_ALERT_GROUP.ENGAGEMENT_SURGE).toBe("WINS");
    expect(TREND_ALERT_GROUP.CONSISTENCY_MILESTONE).toBe("WINS");
    expect(TREND_ALERT_GROUP.MOMENTUM_DECLINE).toBe("NEEDS_ATTENTION");
    expect(TREND_ALERT_GROUP.ENGAGEMENT_DECLINE).toBe("NEEDS_ATTENTION");
    expect(TREND_ALERT_GROUP.CADENCE_COLLAPSE).toBe("NEEDS_ATTENTION");
    expect(TREND_ALERT_GROUP.GOING_DORMANT).toBe("NEEDS_ATTENTION");
    expect(TREND_ALERT_GROUP.AVG_VIEWS_DECLINE).toBe("NEEDS_ATTENTION");
  });

  it("stores the spec severities", () => {
    expect(TREND_ALERT_SEVERITY.MOMENTUM_DECLINE).toBe("WARN");
    expect(TREND_ALERT_SEVERITY.ENGAGEMENT_DECLINE).toBe("INFO");
    expect(TREND_ALERT_SEVERITY.CADENCE_COLLAPSE).toBe("WARN");
    expect(TREND_ALERT_SEVERITY.GOING_DORMANT).toBe("WARN");
    expect(TREND_ALERT_SEVERITY.AVG_VIEWS_DECLINE).toBe("INFO");
    expect(TREND_ALERT_SEVERITY.MOMENTUM_SURGE).toBe("WIN");
    expect(TREND_ALERT_SEVERITY.BREAKOUT_POST).toBe("WIN");
    expect(TREND_ALERT_SEVERITY.ENGAGEMENT_SURGE).toBe("WIN");
    expect(TREND_ALERT_SEVERITY.CONSISTENCY_MILESTONE).toBe("INFO");
  });
});

// ─── deltaPct + window determinism ───────────────────────────────────────────

describe("deltaPct", () => {
  it("is null when prior is 0 (no div-by-zero)", () => {
    expect(deltaPct(100, 0)).toBeNull();
  });

  it("rounds the percent change", () => {
    expect(deltaPct(110, 200)).toBe(-45);
    expect(deltaPct(100, 50)).toBe(100);
  });
});

describe("computeCreatorAggregates — UTC windows", () => {
  const lifetime = { lifetimeVideos: 12, lastPostedAt: post(1, 0).postedAt };

  it("assigns posts to recent (≤6d), prior (7–13d), 30d, and baseline (7–34d) windows", () => {
    const posts: TrendPostInput[] = [
      post(0, 100, 5, 1), // recent + 30d
      post(6, 50, 2, 0), // recent boundary (inclusive) + 30d
      post(7, 200, 4, 2), // prior + 30d + baseline
      post(13, 100, 1, 0), // prior boundary (inclusive) + 30d + baseline
      post(14, 400, 0, 0), // 30d + baseline only
      post(29, 100, 0, 0), // 30d boundary (inclusive) + baseline
      post(30, 999, 0, 0), // baseline only (outside 30d)
      post(34, 50, 0, 0), // baseline boundary (inclusive)
      post(35, 777, 0, 0), // outside every window
    ];
    const a = computeCreatorAggregates("c1", posts, lifetime, NOW);

    expect(a.recentViews).toBe(150);
    expect(a.recentVideos).toBe(2);
    expect(a.recentInteractions).toBe(8);
    expect(a.priorViews).toBe(300);
    expect(a.priorVideos).toBe(2);
    expect(a.priorInteractions).toBe(7);
    expect(a.views30d).toBe(100 + 50 + 200 + 100 + 400 + 100);
    expect(a.videos30d).toBe(6);
    expect(a.baselinePosts28d).toBe(6); // days 7,13,14,29,30,34
    expect(a.lifetimeVideos).toBe(12);
  });

  it("collects EVERY post (with identity) inside the 3-calendar-day breakout window", () => {
    const a = computeCreatorAggregates(
      "c1",
      [post(0, 120, 0, 0, "id-a"), post(2, 400, 0, 0, "id-b"), post(3, 9000, 0, 0, "id-c")],
      lifetime,
      NOW,
    );
    // The day-3 post is too old; both in-window posts are kept with ids so
    // multiple breakouts stay distinct alerts.
    expect(a.breakoutCandidates).toEqual([
      { postId: "id-a", views: 120 },
      { postId: "id-b", views: 400 },
    ]);
  });

  it("counts a streak ending today", () => {
    const posts = [0, 1, 2, 3, 4, 5, 6].map((d) => post(d, 10));
    const a = computeCreatorAggregates("c1", posts, lifetime, NOW);
    expect(a.streakDays).toBe(7);
  });

  it("lets a streak end yesterday (early-cron grace) but breaks on a gap", () => {
    const ending = [1, 2, 3, 4, 5, 6, 7].map((d) => post(d, 10));
    expect(
      computeCreatorAggregates("c1", ending, lifetime, NOW).streakDays,
    ).toBe(7);

    const gapped = [1, 2, 4, 5, 6, 7, 8].map((d) => post(d, 10));
    expect(
      computeCreatorAggregates("c1", gapped, lifetime, NOW).streakDays,
    ).toBe(2);
  });

  it("coalesces null counts to 0", () => {
    const a = computeCreatorAggregates(
      "c1",
      [
        {
          postId: "p-null",
          viewCount: null,
          likeCount: null,
          commentCount: null,
          postedAt: post(0, 0).postedAt,
        },
      ],
      lifetime,
      NOW,
    );
    expect(a.recentViews).toBe(0);
    expect(a.recentInteractions).toBe(0);
    expect(a.recentVideos).toBe(1);
  });

  it("is deterministic within a UTC day (two `now` instants, same windows)", () => {
    const posts = [post(0, 100, 5, 1), post(6, 50), post(7, 200), post(13, 80)];
    const early = new Date("2026-06-10T00:30:00.000Z");
    const late = new Date("2026-06-10T23:59:59.000Z");
    const a = computeCreatorAggregates("c1", posts, lifetime, early);
    const b = computeCreatorAggregates("c1", posts, lifetime, late);
    expect(a).toEqual(b);
    expect(utcDaysAgo(6, early).getTime()).toBe(utcDaysAgo(6, late).getTime());
  });
});

// ─── Catalog unit round-trip (single fraction convention) ────────────────────
//
// Every rate/ratio constant in the catalog is a FRACTION and the evaluator
// consumes it verbatim. These cases DERIVE their fixtures from the catalog
// constants themselves, so any unit drift (a constant changed back to a
// percent, or a ×100/÷100 sneaking into the evaluator) breaks a boundary case
// here: a ratio exactly AT a threshold behaves per the spec's strict (declines)
// / inclusive (surges) rule.

describe("catalog unit round-trip", () => {
  const T = DEFAULT_THRESHOLDS;

  it("MOMENTUM_DECLINE: exactly AT declineThreshold → no fire (strict); just below → fires", () => {
    const prior = 1000;
    const atThreshold = prior * T.momentumDecline.declineThreshold; // 600
    expect(Number.isInteger(atThreshold)).toBe(true);
    const base = { priorViews: prior, priorVideos: 2, recentVideos: 1 };
    expect(fired({ ...base, recentViews: atThreshold })).not.toContain(
      "MOMENTUM_DECLINE",
    );
    expect(fired({ ...base, recentViews: atThreshold - 1 })).toContain(
      "MOMENTUM_DECLINE",
    );
  });

  it("MOMENTUM_SURGE: exactly AT surgeThreshold → fires (inclusive); just below → no fire", () => {
    const prior = 100;
    const atThreshold = prior * T.momentumSurge.surgeThreshold; // 200
    const base = { priorViews: prior, priorVideos: 1, recentVideos: 1 };
    expect(fired({ ...base, recentViews: atThreshold })).toContain(
      "MOMENTUM_SURGE",
    );
    expect(fired({ ...base, recentViews: atThreshold - 1 })).not.toContain(
      "MOMENTUM_SURGE",
    );
  });

  it("AVG_VIEWS_DECLINE: recent avg exactly AT declineThreshold × prior avg → no fire (strict)", () => {
    const priorAvg = 1000; // one prior video
    const atThreshold = priorAvg * T.avgViewsDecline.declineThreshold; // 650
    expect(Number.isInteger(atThreshold)).toBe(true);
    const base = { priorViews: priorAvg, priorVideos: 1, recentVideos: 1 };
    expect(fired({ ...base, recentViews: atThreshold })).not.toContain(
      "AVG_VIEWS_DECLINE",
    );
    expect(fired({ ...base, recentViews: atThreshold - 1 })).toContain(
      "AVG_VIEWS_DECLINE",
    );
  });

  it("ENGAGEMENT_DECLINE: current/prior exactly AT engagementDeclineRatio → no fire (strict)", () => {
    // priorRate = 4 × the minPriorRate floor (comfortably eligible).
    const priorViews = 1000;
    const priorInteractions =
      priorViews * T.engagementDecline.minPriorRate * 4; // 20 → 2.0%
    const recentViews = 1000;
    const atRatio =
      recentViews *
      (priorInteractions / priorViews) *
      RULE_CONSTANTS.engagementDeclineRatio; // 10 → exactly half the rate
    expect(Number.isInteger(atRatio)).toBe(true);
    const base = {
      priorViews,
      priorInteractions,
      priorVideos: 2,
      recentViews,
      recentVideos: 2,
    };
    expect(fired({ ...base, recentInteractions: atRatio })).not.toContain(
      "ENGAGEMENT_DECLINE",
    );
    expect(fired({ ...base, recentInteractions: atRatio - 1 })).toContain(
      "ENGAGEMENT_DECLINE",
    );
  });

  it("ENGAGEMENT_DECLINE: prior rate exactly AT the minPriorRate floor is eligible (inclusive)", () => {
    const priorViews = 1000;
    const priorInteractions = priorViews * T.engagementDecline.minPriorRate; // 5 → 0.5%
    expect(Number.isInteger(priorInteractions)).toBe(true);
    expect(
      fired({
        priorViews,
        priorInteractions,
        priorVideos: 2,
        recentViews: T.engagementDecline.minRecentSampleViews, // exactly AT the sample floor
        recentInteractions: 0, // true drop to 0%
        recentVideos: 1,
      }),
    ).toContain("ENGAGEMENT_DECLINE");
  });

  it("ENGAGEMENT_SURGE: current exactly AT priorRate × surgeMultiplier → fires (inclusive)", () => {
    // Dyadic fixtures (1024 views, rate 16/1024 = 1.5625%) keep every rate
    // and the ×1.5 product exactly representable — the boundary comparison is
    // a true equality, not a float coincidence.
    const priorViews = 1024;
    const priorInteractions = 16; // 1.5625% ≥ the 1% minPriorRate floor
    const recentViews = 1024; // ≥ the 200-view sample floor
    const atMultiplier =
      recentViews *
      (priorInteractions / priorViews) *
      T.engagementSurge.surgeMultiplier; // 24 → exactly 1.5× the prior rate
    expect(Number.isInteger(atMultiplier)).toBe(true);
    const base = {
      priorViews,
      priorInteractions,
      priorVideos: 2,
      recentViews,
      recentVideos: 2,
    };
    expect(fired({ ...base, recentInteractions: atMultiplier })).toContain(
      "ENGAGEMENT_SURGE",
    );
    expect(
      fired({ ...base, recentInteractions: atMultiplier - 1 }),
    ).not.toContain("ENGAGEMENT_SURGE");
  });

  it("BREAKOUT_POST: exactly AT breakoutMultiplier × the self-exclusive avg → fires (inclusive)", () => {
    const baselineAvg = T.breakoutPost.minCreatorAvg + 20; // 120, above the floor
    const baselineViews = baselineAvg * 9;
    const atMultiplier = baselineAvg * T.breakoutPost.breakoutMultiplier; // 360
    expect(Number.isInteger(atMultiplier)).toBe(true);
    const make = (views: number) => ({
      views30d: baselineViews + views,
      videos30d: 10,
      lifetimeVideos: 10,
      breakoutCandidates: [{ postId: "p1", views }],
    });
    expect(fired(make(atMultiplier))).toContain("BREAKOUT_POST");
    expect(fired(make(atMultiplier - 1))).not.toContain("BREAKOUT_POST");
  });
});

describe("VIRAL_VELOCITY", () => {
  function typesFromPosts(posts: TrendPostInput[]): CreatorTrendAlertType[] {
    const aggregates = computeCreatorAggregates(
      "creator-1",
      posts,
      { lifetimeVideos: 3, lastPostedAt: posts[0]?.postedAt ?? null },
      NOW,
    );
    return evaluateCreatorTrends(aggregates, undefined, NOW).map((c) => c.alertType);
  }

  it("fires when a recent post clears the viral-velocity gates", () => {
    expect(typesFromPosts([post(1, 150_000, 5_000, 500, "viral-1")])).toContain("VIRAL_VELOCITY");
  });

  it("does not fire for a slow-burn post below the velocity floor", () => {
    expect(typesFromPosts([post(10, 150_000, 100, 10, "slow-1")])).not.toContain("VIRAL_VELOCITY");
  });
});

describe("same-age snapshot coverage", () => {
  const lifetime = { lifetimeVideos: 10, lastPostedAt: NOW };
  const ageSensitiveTypes = ["MOMENTUM_DECLINE", "MOMENTUM_SURGE", "AVG_VIEWS_DECLINE"];

  it.each([100, 100000])("skips all three age-sensitive rules below 80%% coverage (recent %i)", recentViews => {
    const posts = Array.from({ length: 5 }, (_, i) => ({
      ...post(8, 2000), priorViewCount: i < 3 ? 1000 : null,
    }));
    const a = computeCreatorAggregates("c1", [...posts, post(1, recentViews)], lifetime, NOW);
    expect(a.priorViewsAtSameAge).toBeNull();
    expect(evaluateCreatorTrends(a, undefined, NOW).map(c => c.alertType).filter(t => ageSensitiveTypes.includes(t))).toEqual([]);
  });

  it("enables same-age comparisons at exactly 80% coverage, including zero snapshots", () => {
    const posts = Array.from({ length: 5 }, (_, i) => ({
      ...post(8, 12000), priorViewCount: i < 4 ? 0 : null,
    }));
    expect(computeCreatorAggregates("c1", posts, lifetime, NOW).priorViewsAtSameAge).toBe(0);
    posts[0].priorViewCount = 30000;
    const a = computeCreatorAggregates("c1", [...posts, post(1, 1000)], lifetime, NOW);
    // Covered average 7,500 x 5 prior videos (the uncovered one is not a 0).
    expect(a.priorViewsAtSameAge).toBe(37500);
    expect(evaluateCreatorTrends(a, undefined, NOW).map(c => c.alertType)).toContain("MOMENTUM_DECLINE");
  });

  it("compares like with like at partial coverage (no false surge, no hidden decline)", () => {
    // 5 prior videos, 4 covered at 1,000 each: true same-age total 5,000.
    const prior = Array.from({ length: 5 }, (_, i) => ({ ...post(8, 9000), priorViewCount: i < 4 ? 1000 : null }));
    const surge = computeCreatorAggregates("c1", [...prior, post(1, 8000)], lifetime, NOW);
    expect(surge.priorViewsAtSameAge).toBe(5000);
    expect(evaluateCreatorTrends(surge, undefined, NOW).map(c => c.alertType)).not.toContain("MOMENTUM_SURGE");
    // 2,800 / 5,000 = 0.56: a real decline the uncovered-as-0 sum (0.7) hid.
    const decline = computeCreatorAggregates("c1", [...prior, post(1, 2800)], lifetime, NOW);
    expect(evaluateCreatorTrends(decline, undefined, NOW).map(c => c.alertType)).toContain("MOMENTUM_DECLINE");
  });

  it("keeps engagement's denominator at lifetime views while momentum uses snapshots", () => {
    const a = computeCreatorAggregates("c1", [
      { ...post(8, 60000, 600), priorViewCount: 30000 },
      post(1, 28000, 280),
    ], lifetime, NOW);
    expect(a.priorViews).toBe(60000);
    expect(a.priorViewsAtSameAge).toBe(30000);
    expect(evaluateCreatorTrends(a, undefined, NOW).map(c => c.alertType)).not.toContain("MOMENTUM_DECLINE");
    expect(evaluateCreatorTrends(a, undefined, NOW).map(c => c.alertType)).not.toContain("ENGAGEMENT_DECLINE");
  });
});
