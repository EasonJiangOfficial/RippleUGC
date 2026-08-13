/**
 * Tests for the inspiration-videos cursor-paginated listing.
 *
 * The critical correctness property is that ms-ties on `createdAt` don't
 * cause skips or duplicates — the tuple key (createdAt, id, type) handles
 * that explicitly. Since 2026-07-26 the "recent" tabs additionally round-robin
 * each WINDOW of that order by creator, so the property to hold is the
 * stronger one: every row is returned exactly once across pages regardless of
 * how the window is permuted.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface FakeRow {
  id: string;
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  platform?: string;
  creator?: { platform: string; username?: string | null };
  creatorHandle?: string | null;
  createdAt: Date;
  postedAt?: Date;
  viewCount?: number;
  likeCount?: number;
  /** PublicCreator.isPopular — only the Trending tab's pad filters on it. */
  isPopular?: boolean;
}

const store = vi.hoisted(() => ({
  trend: [] as FakeRow[],
  pcv: [] as FakeRow[],
}));

vi.mock("@/lib/prisma", () => {
  // Apply the tuple where-clause manually so we exercise the same semantics
  // the real DB would: rows at-or-after (cursorDate, cursorId) in
  // (createdAt DESC, id DESC) ordering — inclusive or exclusive on the id tie
  // depending on which comparator the service emitted.
  //
  // `where` is never fully `undefined` — the service always ANDs in the
  // blank-tile exclusions (`thumbnailDeadAt: null`, `thumbnailUrl: {not:null}`),
  // which this fixture's FakeRow doesn't model (they are covered directly in
  // lib/inspiration/__tests__/videos-list-edge-cases.test.ts). So treat
  // "no `.OR` key" the same as "no where at all" and pass rows through.
  function applyCursorWhere(
    rows: FakeRow[],
    where: any | undefined,
  ): FakeRow[] {
    if (!where || !where.OR) return rows;
    const or = where.OR as Array<any>;
    return rows.filter((r) => {
      return or.some((clause) => {
        if (clause.createdAt?.lt) {
          return r.createdAt.getTime() < new Date(clause.createdAt.lt).getTime();
        }
        if (clause.AND) {
          const eqClause = clause.AND[0];
          const idClause = clause.AND[1];
          const eqDate = new Date(eqClause.createdAt).getTime();
          if (r.createdAt.getTime() !== eqDate) return false;
          if (idClause.id?.lt !== undefined) return r.id < idClause.id.lt;
          if (idClause.id?.lte !== undefined) return r.id <= idClause.id.lte;
          return false;
        }
        return false;
      });
    });
  }

  /** The Trending tab's recency + popular-creator scoping. */
  function applyTrendingWhere(rows: FakeRow[], where: any | undefined): FakeRow[] {
    if (!where) return rows;
    let out = rows;
    if (where.postedAt?.gte) {
      const since = new Date(where.postedAt.gte).getTime();
      out = out.filter((r) => (r.postedAt ?? r.createdAt).getTime() >= since);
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

  function sortDescTuple(rows: FakeRow[]): FakeRow[] {
    return [...rows].sort((a, b) => {
      const d = b.createdAt.getTime() - a.createdAt.getTime();
      if (d !== 0) return d;
      if (a.id === b.id) return 0;
      return a.id < b.id ? 1 : -1;
    });
  }

  const prisma = {
    // Popular-creator gate for TrendVideo (selectPopularCreatorTrendVideoIds).
    // Every fixture TrendVideo is treated as popular so existing tests keep
    // reaching findMany; id.in filtering is still applied on the findMany side.
    $queryRaw: async () => store.trend.map((r) => ({ id: r.id })),
    trendVideo: {
      findMany: async ({
        where,
        take,
      }: {
        where?: any;
        orderBy: unknown;
        take: number;
        select: unknown;
      }) => {
        const filtered = applyTrendingWhere(
          applyCursorWhere(store.trend, where),
          where,
        );
        return sortDescTuple(filtered).slice(0, take).map((r) => ({
          id: r.id,
          caption: r.caption,
          thumbnailUrl: r.thumbnailUrl,
          mediaUrl: r.mediaUrl,
          platform: r.platform ?? "TIKTOK",
          createdAt: r.createdAt,
          postedAt: r.postedAt ?? r.createdAt,
          viewCount: r.viewCount ?? 0,
          likeCount: r.likeCount ?? 0,
          creatorHandle: r.creatorHandle ?? null,
        }));
      },
    },
    publicCreatorVideo: {
      findMany: async ({
        where,
        take,
      }: {
        where?: any;
        orderBy: unknown;
        take: number;
        select: unknown;
      }) => {
        const filtered = applyTrendingWhere(
          applyCursorWhere(store.pcv, where),
          where,
        );
        return sortDescTuple(filtered).slice(0, take).map((r) => ({
          id: r.id,
          caption: r.caption,
          thumbnailUrl: r.thumbnailUrl,
          mediaUrl: r.mediaUrl,
          createdAt: r.createdAt,
          postedAt: r.postedAt ?? r.createdAt,
          viewCount: r.viewCount ?? 0,
          likeCount: r.likeCount ?? 0,
          creator: r.creator ?? { platform: "INSTAGRAM", username: null },
        }));
      },
    },
  };
  return { prisma };
});

const { listInspirationVideos, encodeCursor, decodeCursor } = await import(
  "@/lib/inspiration/videos-list"
);

beforeEach(() => {
  store.trend = [];
  store.pcv = [];
});

describe("listInspirationVideos", () => {
  it("returns an empty page when there are no rows", async () => {
    const page = await listInspirationVideos();
    expect(page.items).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  it("merges TrendVideo + PublicCreatorVideo and sorts by createdAt DESC", async () => {
    store.trend = [
      {
        id: "t1",
        caption: "old trend",
        thumbnailUrl: null,
        mediaUrl: null,
        platform: "TIKTOK",
        createdAt: new Date("2026-05-10T00:00:00Z"),
      },
    ];
    store.pcv = [
      {
        id: "p1",
        caption: "new pcv",
        thumbnailUrl: null,
        mediaUrl: null,
        creator: { platform: "INSTAGRAM" },
        createdAt: new Date("2026-05-15T00:00:00Z"),
      },
    ];

    const page = await listInspirationVideos({ limit: 10 });
    expect(page.items).toHaveLength(2);
    expect(page.items[0].id).toBe("p1"); // newer
    expect(page.items[0].type).toBe("PUBLIC_CREATOR_VIDEO");
    expect(page.items[1].id).toBe("t1");
    expect(page.items[1].type).toBe("TREND_VIDEO");
    expect(page.nextCursor).toBeNull();
  });

  it("respects the `type=trend` filter — TrendVideo plus the popular-creator pad only", async () => {
    // The Trending tab is recency-bounded and velocity-ranked, so fixtures
    // must be inside the 14-day window relative to the pinned `now`.
    const now = new Date("2026-06-01T00:00:00Z");
    const recent = new Date("2026-05-30T00:00:00Z");
    store.trend = [
      {
        id: "t1",
        caption: null,
        thumbnailUrl: null,
        mediaUrl: null,
        platform: "TIKTOK",
        createdAt: recent,
        postedAt: recent,
        viewCount: 1000,
      },
    ];
    store.pcv = [
      {
        // An ordinary library creator — NOT admin-marked popular. The Trending
        // tab must not surface it (same popular-only selection as
        // getTrendingFeed). The removed "Creator accounts" UI tab used to be
        // the place for the full PublicCreatorVideo library.
        id: "p1",
        caption: null,
        thumbnailUrl: null,
        mediaUrl: null,
        creator: { platform: "INSTAGRAM", username: "ordinary" },
        createdAt: recent,
        postedAt: recent,
        viewCount: 999_999,
        isPopular: false,
      },
    ];
    const page = await listInspirationVideos({ type: "trend", now });
    expect(page.items.map((x) => x.id)).toEqual(["t1"]);

    // Flip the creator to popular and it becomes eligible — and, being far
    // higher velocity, outranks the TrendVideo.
    store.pcv[0].isPopular = true;
    const padded = await listInspirationVideos({ type: "trend", now });
    expect(padded.items.map((x) => x.id)).toEqual(["p1", "t1"]);
  });

  it("respects the `type=public_creator` filter", async () => {
    store.trend = [
      {
        id: "t1",
        caption: null,
        thumbnailUrl: null,
        mediaUrl: null,
        platform: "TIKTOK",
        createdAt: new Date("2026-05-10T00:00:00Z"),
      },
    ];
    store.pcv = [
      {
        id: "p1",
        caption: null,
        thumbnailUrl: null,
        mediaUrl: null,
        creator: { platform: "INSTAGRAM" },
        createdAt: new Date("2026-05-11T00:00:00Z"),
      },
    ];
    const page = await listInspirationVideos({ type: "public_creator" });
    expect(page.items.map((x) => x.id)).toEqual(["p1"]);
  });

  it("paginates with a tuple cursor and emits nextCursor when more remain", async () => {
    // 5 rows, all unique timestamps. Limit 2 → 3 pages total.
    store.trend = Array.from({ length: 5 }, (_, i) => ({
      id: `t${i + 1}`,
      caption: null,
      thumbnailUrl: null,
      mediaUrl: null,
      platform: "TIKTOK",
      createdAt: new Date(2026, 4, 10 + i),
    }));

    const seen: string[] = [];
    let cursor: string | null | undefined = undefined;
    for (let i = 0; i < 4; i++) {
      const page = await listInspirationVideos({ cursor, limit: 2 });
      seen.push(...page.items.map((x) => x.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }

    // Newest → oldest: t5, t4, t3, t2, t1. No dups, no skips.
    expect(seen).toEqual(["t5", "t4", "t3", "t2", "t1"]);
  });

  it("does not skip or duplicate rows on a millisecond tie (tuple cursor)", async () => {
    // Three rows sharing the exact same createdAt — the classic case
    // that a naive `WHERE createdAt < cursorTs` filter would mis-handle.
    const sameTs = new Date("2026-05-10T12:00:00.000Z");
    store.trend = [
      { id: "a-aaa", caption: null, thumbnailUrl: null, mediaUrl: null, platform: "TIKTOK", createdAt: sameTs },
      { id: "b-bbb", caption: null, thumbnailUrl: null, mediaUrl: null, platform: "TIKTOK", createdAt: sameTs },
      { id: "c-ccc", caption: null, thumbnailUrl: null, mediaUrl: null, platform: "TIKTOK", createdAt: sameTs },
    ];

    // Page 1: limit 1 → must return the highest-id row first (sort DESC by id).
    const p1 = await listInspirationVideos({ limit: 1 });
    expect(p1.items).toHaveLength(1);
    expect(p1.items[0].id).toBe("c-ccc");
    expect(p1.nextCursor).not.toBeNull();

    const p2 = await listInspirationVideos({ cursor: p1.nextCursor, limit: 1 });
    expect(p2.items).toHaveLength(1);
    expect(p2.items[0].id).toBe("b-bbb"); // not skipped

    const p3 = await listInspirationVideos({ cursor: p2.nextCursor, limit: 1 });
    expect(p3.items).toHaveLength(1);
    expect(p3.items[0].id).toBe("a-aaa");
    expect(p3.nextCursor).toBeNull();
  });

  it("clamps limit to [1, 100]", async () => {
    store.trend = Array.from({ length: 5 }, (_, i) => ({
      id: `t${i}`,
      caption: null,
      thumbnailUrl: null,
      mediaUrl: null,
      platform: "TIKTOK",
      createdAt: new Date(2026, 4, 10 + i),
    }));
    const tooSmall = await listInspirationVideos({ limit: 0 });
    expect(tooSmall.items.length).toBeGreaterThan(0); // defaulted

    const tooLarge = await listInspirationVideos({ limit: 9999 });
    // Only 5 rows in our store — cannot exceed 100 either way; we just
    // verify the call completes and respects max bound (no throw).
    expect(tooLarge.items.length).toBeLessThanOrEqual(100);
  });
});

describe("cursor codec", () => {
  it("round-trips (createdAt, id, type) cleanly", () => {
    const ts = new Date("2026-05-10T12:34:56.789Z");
    const enc = encodeCursor(ts, "abc123", "TREND_VIDEO");
    const dec = decodeCursor(enc);
    expect(dec).not.toBeNull();
    expect(dec!.id).toBe("abc123");
    expect(dec!.createdAt).toBe(ts.toISOString());
    expect(dec!.type).toBe("TREND_VIDEO");
  });

  it("preserves PUBLIC_CREATOR_VIDEO type", () => {
    const ts = new Date("2026-05-10T12:34:56.789Z");
    const enc = encodeCursor(ts, "xyz", "PUBLIC_CREATOR_VIDEO");
    const dec = decodeCursor(enc);
    expect(dec!.type).toBe("PUBLIC_CREATOR_VIDEO");
  });

  it("defaults a legacy cursor without type to PUBLIC_CREATOR_VIDEO", () => {
    // Backwards-compat: cursors emitted before the type-tuple change
    // had only {createdAt, id}. We accept them and default the type.
    const legacy = Buffer.from(
      JSON.stringify({ createdAt: "2026-05-10T12:34:56.789Z", id: "abc" }),
    ).toString("base64url");
    const dec = decodeCursor(legacy);
    expect(dec).not.toBeNull();
    expect(dec!.type).toBe("PUBLIC_CREATOR_VIDEO");
  });

  it("returns null for null / empty / malformed input", () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor("")).toBeNull();
    expect(decodeCursor("not-a-real-cursor")).toBeNull();
    expect(decodeCursor(Buffer.from("not json").toString("base64url"))).toBeNull();
    // Valid JSON but wrong shape.
    expect(
      decodeCursor(Buffer.from('{"x":1}').toString("base64url")),
    ).toBeNull();
    // Valid shape but invalid date.
    expect(
      decodeCursor(
        Buffer.from('{"createdAt":"nope","id":"a"}').toString("base64url"),
      ),
    ).toBeNull();
  });
});
