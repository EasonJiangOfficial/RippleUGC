/**
 * Creator-diversity + trending-ranking tests for the planner picker's listing
 * service (lib/inspiration/videos-list.ts), added 2026-07-26 for the owner's
 * report: "Under the All tab I am only seeing videos from this one girl" and
 * "there's a lot of videos under trend right now that seem low quality".
 *
 * Two properties are load-bearing and are asserted separately:
 *
 *   1. DIVERSITY — no single creator may own the first page of "All".
 *   2. EXACTNESS — reordering must not cost pagination its correctness. Every
 *      row in the corpus is returned EXACTLY ONCE across a full scroll, across
 *      several window rollovers, including on millisecond ties.
 *
 * The prisma mock below implements the real WHERE semantics (the inclusive /
 * exclusive tuple comparison, the recency bound, and the popular-creator
 * scoping) so property 2 is genuinely exercised rather than assumed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  id: string;
  createdAt: Date;
  postedAt: Date;
  viewCount: number;
  handle: string;
  isPopular?: boolean;
  /**
   * TrendVideo popular-creator gate (`selectPopularCreatorTrendVideoIds`).
   * Defaults to true so existing ranking fixtures stay eligible; set false to
   * assert a non-popular TrendVideo is excluded from the Trending tab.
   */
  popular?: boolean;
}

const store = vi.hoisted(() => ({
  trend: [] as Row[],
  pcv: [] as Row[],
}));

vi.mock("@/lib/prisma", () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  function matchesOr(row: Row, or: any[]): boolean {
    return or.some((clause) => {
      if (clause.createdAt?.lt !== undefined) {
        return row.createdAt.getTime() < new Date(clause.createdAt.lt).getTime();
      }
      if (clause.AND) {
        const [eq, idClause] = clause.AND;
        if (row.createdAt.getTime() !== new Date(eq.createdAt).getTime()) {
          return false;
        }
        if (idClause.id?.lt !== undefined) return row.id < idClause.id.lt;
        if (idClause.id?.lte !== undefined) return row.id <= idClause.id.lte;
        return false;
      }
      return false;
    });
  }

  function applyWhere(rows: Row[], where: any | undefined): Row[] {
    if (!where) return rows;
    let out = rows;
    if (where.OR) out = out.filter((r) => matchesOr(r, where.OR));
    if (where.postedAt?.gte) {
      const since = new Date(where.postedAt.gte).getTime();
      out = out.filter((r) => r.postedAt.getTime() >= since);
    }
    if (where.creator?.isPopular === true) {
      out = out.filter((r) => r.isPopular === true);
    }
    if (where.id?.in) {
      const allowed = new Set(where.id.in as string[]);
      out = out.filter((r) => allowed.has(r.id));
    }
    return out;
  }

  function order(rows: Row[], orderBy: any): Row[] {
    const clauses = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const c of clauses) {
        if (c.createdAt) {
          const d = b.createdAt.getTime() - a.createdAt.getTime();
          if (d !== 0) return d;
        }
        if (c.postedAt) {
          const d = b.postedAt.getTime() - a.postedAt.getTime();
          if (d !== 0) return d;
        }
        if (c.viewCount) {
          const d = b.viewCount - a.viewCount;
          if (d !== 0) return d;
        }
        if (c.id) {
          if (a.id !== b.id) return a.id < b.id ? 1 : -1;
        }
      }
      return 0;
    });
  }

  const prisma = {
    // Popular-creator gate for TrendVideo — same helper getTrendingFeed uses.
    // Fixture rows are popular by default (`popular !== false`).
    $queryRaw: async () =>
      store.trend
        .filter((r) => r.popular !== false)
        .map((r) => ({ id: r.id })),
    trendVideo: {
      findMany: async ({ where, orderBy, take }: any) =>
        order(applyWhere(store.trend, where), orderBy)
          .slice(0, take)
          .map((r) => ({
            id: r.id,
            caption: `trend ${r.id}`,
            thumbnailUrl: "https://media.rippleugc.com/t.jpg",
            mediaUrl: `https://t/${r.id}.mp4`,
            platform: "TIKTOK",
            createdAt: r.createdAt,
            postedAt: r.postedAt,
            viewCount: r.viewCount,
            likeCount: 0,
            creatorHandle: r.handle,
          })),
    },
    publicCreatorVideo: {
      findMany: async ({ where, orderBy, take }: any) =>
        order(applyWhere(store.pcv, where), orderBy)
          .slice(0, take)
          .map((r) => ({
            id: r.id,
            caption: `pcv ${r.id}`,
            thumbnailUrl: "https://media.rippleugc.com/p.jpg",
            mediaUrl: `https://p/${r.id}.mp4`,
            createdAt: r.createdAt,
            postedAt: r.postedAt,
            viewCount: r.viewCount,
            likeCount: 0,
            creator: { platform: "INSTAGRAM", username: r.handle },
          })),
    },
  };
  /* eslint-enable @typescript-eslint/no-explicit-any */
  return { prisma };
});

const { listInspirationVideos } = await import("@/lib/inspiration/videos-list");

beforeEach(() => {
  store.trend = [];
  store.pcv = [];
});

const T0 = new Date("2026-06-01T00:00:00.000Z").getTime();
/** Row `i` is `i` minutes older than T0 — a strictly descending corpus. */
const at = (i: number) => new Date(T0 - i * 60_000);

/** Drain every page of a filter and return the ids in order. */
async function drain(
  opts: Parameters<typeof listInspirationVideos>[0] & { pageLimit: number },
): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null | undefined = undefined;
  for (let i = 0; i < 200; i++) {
    const page = await listInspirationVideos({
      ...opts,
      cursor,
      limit: opts.pageLimit,
    });
    seen.push(...page.items.map((x) => x.id));
    cursor = page.nextCursor;
    if (!cursor) return seen;
  }
  throw new Error("pagination did not terminate");
}

function counts(ids: string[], handleOf: (id: string) => string) {
  const m = new Map<string, number>();
  for (const id of ids) m.set(handleOf(id), (m.get(handleOf(id)) ?? 0) + 1);
  return m;
}

// ─── 1. Creator diversity on the "All" tab ───────────────────────────────────

describe("'All' tab — creator diversity", () => {
  it("does not let one creator own the first page (the reported bug)", async () => {
    // Reproduces the production shape exactly: a scraper batch drops ONE
    // creator's whole back-catalogue in as the newest rows, then older
    // batches from other creators sit behind it.
    // Production 2026-07-26: the newest 24 rows were 24/24 "buildw.naomi".
    store.pcv = [
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `naomi-${String(i).padStart(2, "0")}`,
        createdAt: at(i),
        postedAt: at(i),
        viewCount: 100,
        handle: "buildw.naomi",
      })),
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `angelo-${String(i).padStart(2, "0")}`,
        createdAt: at(40 + i),
        postedAt: at(40 + i),
        viewCount: 100,
        handle: "angeloscantina",
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `rick-${String(i).padStart(2, "0")}`,
        createdAt: at(80 + i),
        postedAt: at(80 + i),
        viewCount: 100,
        handle: "rickgetsjobs",
      })),
    ];

    const page = await listInspirationVideos({ limit: 24 });
    const handleOf = (id: string) => id.split("-")[0];
    const perCreator = counts(
      page.items.map((i) => i.id),
      handleOf,
    );

    expect(page.items).toHaveLength(24);
    // Before the fix this was 1 creator / 24 tiles.
    expect(perCreator.size).toBe(3);
    for (const [, n] of perCreator) expect(n).toBeLessThanOrEqual(9);
  });

  it("keeps the newest creator's newest video first (recency still leads)", async () => {
    store.pcv = [
      { id: "newest", createdAt: at(0), postedAt: at(0), viewCount: 1, handle: "a" },
      { id: "b1", createdAt: at(1), postedAt: at(1), viewCount: 1, handle: "b" },
      { id: "a2", createdAt: at(2), postedAt: at(2), viewCount: 1, handle: "a" },
    ];
    const page = await listInspirationVideos({ limit: 3 });
    expect(page.items[0].id).toBe("newest");
    // Round-robin: a's best, then b's best, then a's second.
    expect(page.items.map((i) => i.id)).toEqual(["newest", "b1", "a2"]);
  });

  it("mixes BOTH source tables into the same round-robin", async () => {
    store.trend = Array.from({ length: 6 }, (_, i) => ({
      id: `t-${i}`,
      createdAt: at(i),
      postedAt: at(i),
      viewCount: 1,
      handle: "trendguy",
    }));
    store.pcv = Array.from({ length: 6 }, (_, i) => ({
      id: `p-${i}`,
      createdAt: at(10 + i),
      postedAt: at(10 + i),
      viewCount: 1,
      handle: "pcvgal",
    }));
    const page = await listInspirationVideos({ limit: 6 });
    // Alternating, not six trend rows then six pcv rows.
    expect(page.items.map((i) => i.id.split("-")[0])).toEqual([
      "t",
      "p",
      "t",
      "p",
      "t",
      "p",
    ]);
  });
});

// ─── 2. Pagination exactness under reordering ────────────────────────────────

describe("'All' tab — pagination stays exact under diversification", () => {
  it("returns every row exactly once across many window rollovers", async () => {
    // limit 2 ⇒ window 16, so a 60-row corpus spans ~4 windows.
    store.trend = Array.from({ length: 30 }, (_, i) => ({
      id: `t${String(i).padStart(2, "0")}`,
      createdAt: at(i * 2),
      postedAt: at(i * 2),
      viewCount: 1,
      handle: `c${i % 4}`,
    }));
    store.pcv = Array.from({ length: 30 }, (_, i) => ({
      id: `p${String(i).padStart(2, "0")}`,
      createdAt: at(i * 2 + 1),
      postedAt: at(i * 2 + 1),
      viewCount: 1,
      handle: `c${i % 5}`,
    }));

    const seen = await drain({ pageLimit: 2 });
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60); // no duplicates
    const expected = [...store.trend, ...store.pcv].map((r) => r.id).sort();
    expect([...seen].sort()).toEqual(expected); // no skips
  });

  it("survives millisecond ties across BOTH tables without dup or skip", async () => {
    const tie = new Date(T0);
    store.trend = ["a", "b", "c"].map((s) => ({
      id: s,
      createdAt: tie,
      postedAt: tie,
      viewCount: 1,
      handle: "x",
    }));
    // Same (createdAt, id) in the other table — the exact cross-table cuid
    // collision the tertiary `type` key exists for.
    store.pcv = ["a", "b", "c"].map((s) => ({
      id: s,
      createdAt: tie,
      postedAt: tie,
      viewCount: 1,
      handle: "y",
    }));

    const pages: string[] = [];
    let cursor: string | null | undefined = undefined;
    const keys: string[] = [];
    for (let i = 0; i < 20; i++) {
      const page = await listInspirationVideos({ cursor, limit: 1 });
      for (const item of page.items) {
        pages.push(item.id);
        keys.push(`${item.type}:${item.id}`);
      }
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(keys).toHaveLength(6);
    expect(new Set(keys).size).toBe(6);
  });

  it("terminates with nextCursor=null on the last page", async () => {
    store.trend = Array.from({ length: 5 }, (_, i) => ({
      id: `t${i}`,
      createdAt: at(i),
      postedAt: at(i),
      viewCount: 1,
      handle: "solo",
    }));
    const p1 = await listInspirationVideos({ limit: 3 });
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await listInspirationVideos({ cursor: p1.nextCursor, limit: 3 });
    expect(p2.items).toHaveLength(2);
    expect(p2.nextCursor).toBeNull();
  });

  it("ignores a Trending cursor pasted into an 'All' request (restarts cleanly)", async () => {
    store.trend = [
      { id: "t0", createdAt: at(0), postedAt: at(0), viewCount: 10, handle: "a" },
    ];
    store.pcv = [
      {
        id: "p0",
        createdAt: at(1),
        postedAt: at(1),
        viewCount: 10,
        handle: "b",
        isPopular: true,
      },
    ];
    const trending = await listInspirationVideos({
      type: "trend",
      limit: 1,
      now: new Date(T0),
    });
    expect(trending.nextCursor).not.toBeNull();

    const all = await listInspirationVideos({
      cursor: trending.nextCursor,
      limit: 10,
    });
    // Cross-mode cursor is discarded → full first page, not a silent skip.
    expect(all.items.map((i) => i.id).sort()).toEqual(["p0", "t0"]);
  });
});

// ─── 3. Trending tab ─────────────────────────────────────────────────────────

describe("'Trending' tab — ranked by engagement velocity, not recency", () => {
  const now = new Date(T0);
  const hoursAgo = (h: number) => new Date(T0 - h * 3600_000);

  it("puts the fast-moving video above the merely-newer one", async () => {
    store.trend = [
      // Freshly scraped but almost nobody watched it — the "low quality"
      // rows the owner complained about.
      {
        id: "dud",
        createdAt: hoursAgo(1),
        postedAt: hoursAgo(4),
        viewCount: 102,
        handle: "dud-creator",
      },
      // Older row, enormous velocity.
      {
        id: "banger",
        createdAt: hoursAgo(48),
        postedAt: hoursAgo(24),
        viewCount: 2_200_000,
        handle: "banger-creator",
      },
    ];
    const page = await listInspirationVideos({ type: "trend", limit: 10, now });
    expect(page.items.map((i) => i.id)).toEqual(["banger", "dud"]);

    // Sanity: the SAME two rows under the "All" tab are recency-ordered, so
    // this really is a different ranking and not an accident of the fixture.
    const all = await listInspirationVideos({ limit: 10 });
    expect(all.items.map((i) => i.id)).toEqual(["dud", "banger"]);
  });

  it("caps one creator at MAX_VIDEOS_PER_CREATOR (4) in the ranked feed", async () => {
    store.trend = Array.from({ length: 10 }, (_, i) => ({
      id: `hog-${i}`,
      createdAt: hoursAgo(2),
      postedAt: hoursAgo(2),
      viewCount: 1_000_000 - i,
      handle: "hog",
    }));
    store.trend.push({
      id: "other",
      createdAt: hoursAgo(2),
      postedAt: hoursAgo(2),
      viewCount: 5,
      handle: "other",
    });
    const seen = await drain({ type: "trend", now, pageLimit: 24 });
    expect(seen.filter((id) => id.startsWith("hog-"))).toHaveLength(4);
    expect(seen).toContain("other");
  });

  it("drops rows outside the 14-day lookback", async () => {
    store.trend = [
      {
        id: "inside",
        createdAt: hoursAgo(1),
        postedAt: hoursAgo(24),
        viewCount: 1000,
        handle: "a",
      },
      {
        id: "stale",
        createdAt: hoursAgo(1),
        postedAt: new Date(T0 - 20 * 24 * 3600_000),
        viewCount: 9_000_000,
        handle: "b",
      },
    ];
    const page = await listInspirationVideos({ type: "trend", limit: 10, now });
    expect(page.items.map((i) => i.id)).toEqual(["inside"]);
  });

  it("pads a thin TrendVideo corpus with popular-creator videos, ranked together", async () => {
    // Production 2026-07-26: only 6 TrendVideo rows inside the window, while
    // the popular-creator pool had 668. Without the pad the tab is empty-ish;
    // with a primary-first concatenation a 102-view row outranks a 2.2M one.
    store.trend = [
      {
        id: "weak-trend",
        createdAt: hoursAgo(1),
        postedAt: hoursAgo(4),
        viewCount: 102,
        handle: "weak",
      },
    ];
    store.pcv = [
      {
        id: "strong-pcv",
        createdAt: hoursAgo(3),
        postedAt: hoursAgo(6),
        viewCount: 2_200_000,
        handle: "strong",
        isPopular: true,
      },
      {
        id: "not-popular",
        createdAt: hoursAgo(3),
        postedAt: hoursAgo(6),
        viewCount: 5_000_000,
        handle: "unlisted",
        isPopular: false,
      },
    ];
    const page = await listInspirationVideos({ type: "trend", limit: 10, now });
    expect(page.items.map((i) => i.id)).toEqual(["strong-pcv", "weak-trend"]);
    expect(page.items.map((i) => i.type)).toEqual([
      "PUBLIC_CREATOR_VIDEO",
      "TREND_VIDEO",
    ]);
  });

  it("excludes TrendVideos from creators who are not currently popular", async () => {
    // Owner ruling (same as getTrendingFeed): F1 / Sky News / media brands
    // that win hashtag discovery must not appear on Trending just because they
    // have enormous view counts.
    store.trend = [
      {
        id: "brand",
        createdAt: hoursAgo(1),
        postedAt: hoursAgo(2),
        viewCount: 50_000_000,
        handle: "f1",
        popular: false,
      },
      {
        id: "creator",
        createdAt: hoursAgo(1),
        postedAt: hoursAgo(3),
        viewCount: 80_000,
        handle: "ugc-creator",
      },
    ];
    const page = await listInspirationVideos({ type: "trend", limit: 10, now });
    expect(page.items.map((i) => i.id)).toEqual(["creator"]);
  });

  it("paginates the ranked feed without dups or skips, then ends", async () => {
    store.trend = Array.from({ length: 30 }, (_, i) => ({
      id: `r${String(i).padStart(2, "0")}`,
      createdAt: hoursAgo(2),
      postedAt: hoursAgo(3 + i),
      viewCount: (i + 1) * 137,
      handle: `c${i % 9}`,
    }));
    const seen = await drain({ type: "trend", now, pageLimit: 4 });
    expect(new Set(seen).size).toBe(seen.length); // no dups
    // 9 creators × cap 4 = 36 ≥ 30, so nothing is capped away here.
    expect(seen).toHaveLength(30);
  });

  it("pins the scoring instant in the cursor so page 2 ranks identically", async () => {
    store.trend = Array.from({ length: 6 }, (_, i) => ({
      id: `x${i}`,
      createdAt: hoursAgo(2),
      postedAt: hoursAgo(2 + i),
      viewCount: 1000 * (6 - i),
      handle: `c${i}`,
    }));
    const p1 = await listInspirationVideos({ type: "trend", limit: 3, now });
    const anchored = JSON.parse(
      Buffer.from(p1.nextCursor!, "base64url").toString("utf8"),
    ) as { anchor?: string; mode?: string; offset?: number };
    expect(anchored.mode).toBe("trending");
    expect(anchored.anchor).toBe(now.toISOString());
    expect(anchored.offset).toBe(3);

    // Page 2 fetched with a DIFFERENT wall clock still resumes correctly,
    // because the cursor's anchor — not `now` — drives the scores.
    const p2 = await listInspirationVideos({
      type: "trend",
      limit: 3,
      cursor: p1.nextCursor,
      now: new Date(T0 + 6 * 3600_000),
    });
    expect([...p1.items, ...p2.items].map((i) => i.id)).toEqual([
      "x0",
      "x1",
      "x2",
      "x3",
      "x4",
      "x5",
    ]);
  });
});
