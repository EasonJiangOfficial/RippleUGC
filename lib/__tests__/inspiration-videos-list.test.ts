/**
 * Tests for the inspiration-videos cursor-paginated listing.
 *
 * The critical correctness property is that ms-ties on `createdAt` don't
 * cause skips or duplicates — the tuple cursor (createdAt, id) handles
 * that explicitly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface FakeRow {
  id: string;
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  platform?: string;
  creator?: { platform: string };
  createdAt: Date;
}

const store = vi.hoisted(() => ({
  trend: [] as FakeRow[],
  pcv: [] as FakeRow[],
}));

vi.mock("@/lib/prisma", () => {
  // Apply the tuple-cursor where-clause manually so we exercise the same
  // semantics the real DB would: rows strictly before (cursorDate, cursorId)
  // in (createdAt DESC, id DESC) ordering.
  //
  // `where` is no longer ever fully `undefined` (2026-07-24) — the service
  // now always ANDs in `thumbnailDeadAt: null` (a dead-row exclusion this
  // fixture's FakeRow doesn't model), so a cursor-less call now produces
  // `where = { thumbnailDeadAt: null }` with no `.OR` key rather than
  // `where = undefined`. This fixture only needs to emulate the CURSOR
  // semantics (dead-row filtering is covered directly in
  // lib/inspiration/__tests__/videos-list-edge-cases.test.ts), so treat
  // "no `.OR` key" the same as the old "no where at all" — pass every row
  // through untouched.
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

  function sortDescTuple(rows: FakeRow[]): FakeRow[] {
    return [...rows].sort((a, b) => {
      const d = b.createdAt.getTime() - a.createdAt.getTime();
      if (d !== 0) return d;
      if (a.id === b.id) return 0;
      return a.id < b.id ? 1 : -1;
    });
  }

  const prisma = {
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
        const filtered = applyCursorWhere(store.trend, where);
        return sortDescTuple(filtered).slice(0, take).map((r) => ({
          id: r.id,
          caption: r.caption,
          thumbnailUrl: r.thumbnailUrl,
          mediaUrl: r.mediaUrl,
          platform: r.platform ?? "TIKTOK",
          createdAt: r.createdAt,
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
        const filtered = applyCursorWhere(store.pcv, where);
        return sortDescTuple(filtered).slice(0, take).map((r) => ({
          id: r.id,
          caption: r.caption,
          thumbnailUrl: r.thumbnailUrl,
          mediaUrl: r.mediaUrl,
          createdAt: r.createdAt,
          creator: r.creator ?? { platform: "INSTAGRAM" },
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

  it("respects the `type=trend` filter", async () => {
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
    const page = await listInspirationVideos({ type: "trend" });
    expect(page.items.map((x) => x.id)).toEqual(["t1"]);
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
