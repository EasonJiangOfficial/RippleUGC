/**
 * STRESS + correctness tests for the CREATORS-HEALTH lane (visuals 5–8) —
 * `lib/community/dashboard/creators-health.ts`.
 *
 * Visuals:
 *  - (5) activity   — active vs dormant by last PlatformPost.postedAt.
 *  - (6) engagement — (likes + comments) / views per member, sorted desc.
 *  - (7) momentum   — last-7d vs prior-7d views per member, sorted by |delta|.
 *  - (8) avgViews   — totalViews / de-duped videoCount per member, sorted desc.
 *
 * The module issues TWO PlatformPost reads: its own engagement scan AND the one
 * inside `aggregateMemberViewStats` (for the de-duped avg-views video count).
 * The mock dispatches by `select` shape so each read gets the right rows.
 *
 * STRESS focus: hundreds of members × thousands of posts complete fast, EVERY
 * member appears in each ranked list exactly once (even zero-content members),
 * the lists are correctly SORTED, and the active/dormant split sums to total.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { aggregateCreatorsHealth } from "@/lib/community/dashboard/creators-health";

/** Noon-UTC timestamp `daysAgo` days back. */
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - days);
  return d;
}

interface PostStub {
  userId: string;
  viewCount?: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  postedAt?: Date | null;
  unifiedVideoId?: string | null;
}

/** Row shaped for the engagement scan (likes/comments/postedAt). */
function engRow(s: PostStub) {
  return {
    viewCount: s.viewCount ?? null,
    likeCount: s.likeCount ?? null,
    commentCount: s.commentCount ?? null,
    postedAt: s.postedAt ?? null,
    connectedAccount: { userId: s.userId },
  };
}

/** Row shaped for `aggregateMemberViewStats` (viewCount + unified link). */
let fixtureId = 0;
function statsRow(s: PostStub) {
  return {
    id: `row-${++fixtureId}`, platform: "INSTAGRAM", platformPostId: `post-${fixtureId}`,
    permalinkUrl: null, connectedAccountId: `account-${s.userId}`, postedAt: s.postedAt ?? null,
    likeCount: null, commentCount: null, shareCount: null, savedCount: null,
    scheduledPostTarget: null, facebookCrosspostTarget: null,
    viewCount: s.viewCount ?? null,
    connectedAccount: { userId: s.userId },
    unifiedVideoLink: s.unifiedVideoId
      ? { unifiedVideoId: s.unifiedVideoId }
      : null,
  };
}

/**
 * Wire `platformPost.findMany` to dispatch by `select` shape:
 *  - `aggregateMemberViewStats` selects `scheduledPostTarget` → `statsRows`.
 *  - the engagement scan selects `likeCount` without that edge → `engRows`.
 */
function wire(engRows: unknown[], statsRows: unknown[]): void {
  mockPrisma.platformPost.findMany.mockImplementation(
    async (args: { select?: Record<string, unknown> }) => {
      const sel = args?.select ?? {};
      if ("scheduledPostTarget" in sel) return statsRows;
      if ("likeCount" in sel) return engRows;
      return [];
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

// ─────────────────────────── empty / zero-content ─────────────────────────

describe("aggregateCreatorsHealth · empty + zero-content members", () => {
  it("no members → all-zero activity, empty ranked lists, no DB read", async () => {
    const out = await aggregateCreatorsHealth([], []);
    expect(out.activity).toEqual({
      activeWindowDays: 30,
      active: 0,
      dormant: 0,
      total: 0,
    });
    expect(out.engagement).toEqual([]);
    expect(out.momentum).toEqual([]);
    expect(out.avgViews).toEqual([]);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("members with zero posts still appear in every ranked list (rate/avg = 0)", async () => {
    wire([], []);
    const members = [
      { creatorId: "a", name: "Alice", image: null },
      { creatorId: "b", name: "Bob", image: null },
    ];
    const out = await aggregateCreatorsHealth(["a", "b"], members);
    expect(out.activity).toEqual({
      activeWindowDays: 30,
      active: 0,
      dormant: 2,
      total: 2,
    });
    expect(out.engagement).toHaveLength(2);
    expect(out.momentum).toHaveLength(2);
    expect(out.avgViews).toHaveLength(2);
    for (const r of out.engagement) {
      expect(r.rate).toBe(0);
      expect(Number.isNaN(r.rate)).toBe(false);
    }
    for (const r of out.avgViews) expect(r.avgViews).toBe(0);
  });
});

// ────────────────────────────── correctness ───────────────────────────────

describe("aggregateCreatorsHealth · correctness (5–8)", () => {
  it("activity flags members posting within the window as active", async () => {
    wire(
      [
        engRow({ userId: "active", postedAt: daysAgo(3), viewCount: 10 }),
        engRow({ userId: "dormant", postedAt: daysAgo(90), viewCount: 10 }),
      ],
      [],
    );
    const members = [
      { creatorId: "active", name: "A", image: null },
      { creatorId: "dormant", name: "D", image: null },
      { creatorId: "never", name: "N", image: null }, // no posts at all
    ];
    const out = await aggregateCreatorsHealth(["active", "dormant", "never"], members, 30);
    expect(out.activity.active).toBe(1);
    expect(out.activity.dormant).toBe(2);
    expect(out.activity.total).toBe(3);
    expect(out.activity.active + out.activity.dormant).toBe(out.activity.total);
  });

  it("engagement = (likes+comments)/views, sorted desc, 0 when no views", async () => {
    wire(
      [
        // hi: (90+10)/1000 = 0.1
        engRow({ userId: "hi", postedAt: daysAgo(1), viewCount: 1000, likeCount: 90, commentCount: 10 }),
        // lo: (5+0)/1000 = 0.005
        engRow({ userId: "lo", postedAt: daysAgo(1), viewCount: 1000, likeCount: 5, commentCount: 0 }),
        // zero: likes but no views → rate 0
        engRow({ userId: "zero", postedAt: daysAgo(1), viewCount: 0, likeCount: 50, commentCount: 50 }),
      ],
      [],
    );
    const members = [
      { creatorId: "lo", name: "Lo", image: null },
      { creatorId: "hi", name: "Hi", image: null },
      { creatorId: "zero", name: "Z", image: null },
    ];
    const out = await aggregateCreatorsHealth(["lo", "hi", "zero"], members);
    expect(out.engagement.map((r) => r.creatorId)).toEqual(["hi", "lo", "zero"]);
    expect(out.engagement[0].rate).toBeCloseTo(0.1, 6);
    expect(out.engagement.find((r) => r.creatorId === "zero")!.rate).toBe(0);
  });

  it("momentum compares last-7d vs prior-7d, sorted by |delta| desc", async () => {
    wire(
      [
        // surger: 9000 recent vs 100 prior → delta +8900
        engRow({ userId: "surger", postedAt: daysAgo(1), viewCount: 9000 }),
        engRow({ userId: "surger", postedAt: daysAgo(10), viewCount: 100 }),
        // faller: 50 recent vs 5000 prior → delta -4950
        engRow({ userId: "faller", postedAt: daysAgo(2), viewCount: 50 }),
        engRow({ userId: "faller", postedAt: daysAgo(9), viewCount: 5000 }),
      ],
      [],
    );
    const members = [
      { creatorId: "surger", name: "S", image: null },
      { creatorId: "faller", name: "F", image: null },
    ];
    const out = await aggregateCreatorsHealth(["surger", "faller"], members);
    // Biggest absolute movement first.
    expect(out.momentum[0].creatorId).toBe("surger");
    expect(out.momentum[0].delta).toBe(8900);
    expect(out.momentum[0].direction).toBe("up");
    const faller = out.momentum.find((r) => r.creatorId === "faller")!;
    expect(faller.delta).toBe(-4950);
    expect(faller.direction).toBe("down");
  });

  it("avgViews uses the de-duped video count (cross-platform = one video)", async () => {
    // Engagement scan irrelevant to avg; stats scan drives the de-dup.
    wire(
      [engRow({ userId: "m1", postedAt: daysAgo(1), viewCount: 100 })],
      [
        // m1: one unified video across 2 platforms (best copy: 300 views) = 1 video,
        // 300 total views → avg 300.
        statsRow({ userId: "m1", viewCount: 100, unifiedVideoId: "uv-1" }),
        statsRow({ userId: "m1", viewCount: 300, unifiedVideoId: "uv-1" }),
      ],
    );
    const members = [{ creatorId: "m1", name: "M1", image: null }];
    const out = await aggregateCreatorsHealth(["m1"], members);
    const m1 = out.avgViews.find((r) => r.creatorId === "m1")!;
    expect(m1.videoCount).toBe(1);
    expect(m1.totalViews).toBe(300);
    expect(m1.avgViews).toBe(300);
  });
});

// ─────────────────────────────── STRESS ───────────────────────────────────

describe("aggregateCreatorsHealth · STRESS (500 members × 10,000 posts)", () => {
  it("every member appears once per ranked list, lists are sorted, fast", async () => {
    const MEMBERS = 500;
    const POSTS = 10000;
    const memberIds = Array.from({ length: MEMBERS }, (_, i) => `m-${i}`);
    const members = memberIds.map((id, i) => ({
      creatorId: id,
      name: `Member ${i}`,
      image: null,
    }));

    const engRows = [];
    const statsRows = [];
    for (let i = 0; i < POSTS; i++) {
      const uid = `m-${i % MEMBERS}`;
      const views = (i % 5000) + 1;
      const dayBack = i % 60; // some in last 7d, some in prior 7d, some dormant
      engRows.push(
        engRow({
          userId: uid,
          viewCount: views,
          likeCount: i % 100,
          commentCount: i % 20,
          postedAt: daysAgo(dayBack),
        }),
      );
      statsRows.push(
        statsRow({
          userId: uid,
          viewCount: views,
          unifiedVideoId: i % 4 === 0 ? `uv-${i % 2000}` : null,
        }),
      );
    }
    wire(engRows, statsRows);

    const t0 = performance.now();
    const out = await aggregateCreatorsHealth(memberIds, members, 30);
    const ms = performance.now() - t0;

    // Every member appears EXACTLY once in each ranked list.
    expect(out.engagement).toHaveLength(MEMBERS);
    expect(out.momentum).toHaveLength(MEMBERS);
    expect(out.avgViews).toHaveLength(MEMBERS);
    expect(new Set(out.engagement.map((r) => r.creatorId)).size).toBe(MEMBERS);
    expect(new Set(out.avgViews.map((r) => r.creatorId)).size).toBe(MEMBERS);

    // Activity split sums to total.
    expect(out.activity.active + out.activity.dormant).toBe(MEMBERS);
    expect(out.activity.total).toBe(MEMBERS);

    // Ranked lists are correctly ordered.
    for (let i = 1; i < out.engagement.length; i++) {
      expect(out.engagement[i - 1].rate).toBeGreaterThanOrEqual(out.engagement[i].rate);
    }
    for (let i = 1; i < out.avgViews.length; i++) {
      expect(out.avgViews[i - 1].avgViews).toBeGreaterThanOrEqual(out.avgViews[i].avgViews);
    }
    for (let i = 1; i < out.momentum.length; i++) {
      expect(Math.abs(out.momentum[i - 1].delta)).toBeGreaterThanOrEqual(
        Math.abs(out.momentum[i].delta),
      );
    }

    // No NaN anywhere.
    for (const r of out.engagement) expect(Number.isNaN(r.rate)).toBe(false);
    for (const r of out.avgViews) expect(Number.isNaN(r.avgViews)).toBe(false);

    expect(ms).toBeLessThan(2000);
  });
});
