/**
 * Edge-case + adversarial tests for the inspiration videos-list service
 * (lib/inspiration/videos-list.ts).
 *
 * Coverage focus (none of this is exercised by an existing test):
 *   - the opaque cursor codec: round-trip, base64url safety, and the full
 *     menu of malformed inputs decodeCursor() must swallow (no throw)
 *   - clampLimit boundary math (undefined / 0 / negative / fractional / huge /
 *     non-finite)
 *   - the in-memory merge + total-ordering sort across the two source tables,
 *     including the millisecond-tie and cross-table cuid-collision cases the
 *     triple cursor exists to defend against
 *   - pagination: nextCursor only when there is genuinely a next page, and the
 *     over-fetch (limit + 1) not leaking into the returned slice
 *   - filter routing ("all" / "trend" / "public_creator") to the right tables
 *
 * The two source tables are reached only through prisma.findMany, which we
 * mock — no DB required.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    trendVideo: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
    // selectPopularCreatorTrendVideoIds (popular-creator gate) hits this.
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  encodeCursor,
  decodeCursor,
  listInspirationVideos,
  diversityWindowSize,
  type InspirationVideoType,
} from "@/lib/inspiration/videos-list";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  // Open the popular-creator gate by default so findMany is reached;
  // tests that care about an empty gate override this.
  prismaMock.$queryRaw.mockResolvedValue([{ id: "__gate-open__" }]);
});

// ─── helpers ──────────────────────────────────────────────────────────────

/**
 * A TrendVideo row as Prisma returns it (matching videos-list's `select`).
 *
 * NOTE the fixtures deliberately keep `thumbnailUrl: null` where a test is
 * about wire-shape normalisation. The service's WHERE clause now also excludes
 * `thumbnailUrl: null` rows, so such a row could not come back from the real
 * DB — but these mocks return rows verbatim, which is exactly what lets the
 * normalisation be asserted in isolation.
 */
function trendRow(id: string, createdAt: Date, over: Partial<Record<string, unknown>> = {}) {
  return {
    id,
    caption: `trend ${id}`,
    thumbnailUrl: null,
    mediaUrl: `https://t/${id}.mp4`,
    platform: "TIKTOK",
    createdAt,
    postedAt: createdAt,
    viewCount: 0,
    likeCount: 0,
    creatorHandle: null,
    ...over,
  };
}

/** A PublicCreatorVideo row as Prisma returns it (note nested creator). */
function pcvRow(id: string, createdAt: Date, platform = "INSTAGRAM") {
  return {
    id,
    caption: `pcv ${id}`,
    thumbnailUrl: null,
    mediaUrl: `https://p/${id}.mp4`,
    createdAt,
    postedAt: createdAt,
    viewCount: 0,
    likeCount: 0,
    creator: { platform, username: null },
  };
}

const iso = (s: string) => new Date(s);

// ─── cursor codec ───────────────────────────────────────────────────────────

describe("encodeCursor / decodeCursor — round trip", () => {
  it("round-trips (createdAt, id, type) exactly", () => {
    const d = iso("2026-05-01T10:20:30.123Z");
    const token = encodeCursor(d, "abc123", "TREND_VIDEO");
    const decoded = decodeCursor(token);
    expect(decoded).toEqual({
      createdAt: d.toISOString(),
      id: "abc123",
      type: "TREND_VIDEO",
    });
  });

  it("produces a URL-safe token (no +, /, or = padding)", () => {
    // Use an id that, with the JSON envelope, forces bytes that base64 would
    // otherwise encode as + or /. base64url must replace them.
    const token = encodeCursor(
      iso("2026-05-01T00:00:00.000Z"),
      "id>>>???///+++",
      "PUBLIC_CREATOR_VIDEO",
    );
    expect(token).not.toMatch(/[+/=]/);
    // Still decodes back to the same id.
    expect(decodeCursor(token)?.id).toBe("id>>>???///+++");
  });

  it("preserves PUBLIC_CREATOR_VIDEO type through the round trip", () => {
    const token = encodeCursor(iso("2026-01-01T00:00:00.000Z"), "x", "PUBLIC_CREATOR_VIDEO");
    expect(decodeCursor(token)?.type).toBe("PUBLIC_CREATOR_VIDEO");
  });
});

describe("decodeCursor — malformed input is swallowed (returns null, never throws)", () => {
  it("returns null for null / undefined / empty string", () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor("")).toBeNull();
  });

  it("returns null for non-base64 / non-JSON garbage", () => {
    expect(decodeCursor("!!!not-base64!!!")).toBeNull();
    // Valid base64url that decodes to non-JSON text.
    const notJson = Buffer.from("hello world", "utf8").toString("base64url");
    expect(decodeCursor(notJson)).toBeNull();
  });

  it("returns null when the JSON is a primitive / array (not an object)", () => {
    for (const payload of ["42", '"a string"', "[1,2,3]", "null", "true"]) {
      const tok = Buffer.from(payload, "utf8").toString("base64url");
      expect(decodeCursor(tok)).toBeNull();
    }
  });

  it("returns null when required fields are missing or wrong-typed", () => {
    const bad = [
      { id: "x", type: "TREND_VIDEO" }, // no createdAt
      { createdAt: "2026-01-01T00:00:00.000Z" }, // no id
      { createdAt: 12345, id: "x" }, // createdAt not a string
      { createdAt: "2026-01-01T00:00:00.000Z", id: 999 }, // id not a string
    ];
    for (const obj of bad) {
      const tok = Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
      expect(decodeCursor(tok)).toBeNull();
    }
  });

  it("returns null when createdAt is a string but not a valid date", () => {
    const tok = Buffer.from(
      JSON.stringify({ createdAt: "not-a-date", id: "x", type: "TREND_VIDEO" }),
      "utf8",
    ).toString("base64url");
    expect(decodeCursor(tok)).toBeNull();
  });

  it("defaults a legacy cursor with NO type field to PUBLIC_CREATOR_VIDEO (back-compat)", () => {
    const tok = Buffer.from(
      JSON.stringify({ createdAt: "2026-01-01T00:00:00.000Z", id: "legacy" }),
      "utf8",
    ).toString("base64url");
    expect(decodeCursor(tok)?.type).toBe("PUBLIC_CREATOR_VIDEO");
  });

  it("defaults an unknown / bogus type value to PUBLIC_CREATOR_VIDEO", () => {
    const tok = Buffer.from(
      JSON.stringify({
        createdAt: "2026-01-01T00:00:00.000Z",
        id: "x",
        type: "SOMETHING_ELSE",
      }),
      "utf8",
    ).toString("base64url");
    expect(decodeCursor(tok)?.type).toBe("PUBLIC_CREATOR_VIDEO");
  });
});

// ─── clampLimit (via the public list API) ────────────────────────────────────
//
// clampLimit isn't exported, so we observe it indirectly through the Prisma
// `take` argument and through how many items come back.
//
// The over-fetch is no longer `limit + 1`: "recent" mode diversifies inside a
// WINDOW of the strict order (see the module doc), so it fetches
// `diversityWindowSize(limit) + 1` — the +1 being the head of the NEXT window.

describe("limit clamping (observed via prisma `take` = diversity window + 1)", () => {
  function takeFor(table: "trendVideo" | "publicCreatorVideo"): number {
    return (prismaMock[table].findMany.mock.calls[0][0] as { take: number }).take;
  }

  it("exposes the window formula: 8 pages' worth, capped at 240", () => {
    expect(diversityWindowSize(24)).toBe(192);
    expect(diversityWindowSize(9)).toBe(72);
    expect(diversityWindowSize(100)).toBe(240); // capped
    expect(diversityWindowSize(1)).toBe(8);
  });

  it("defaults to 24 when limit is undefined → window 192, over-fetches 193", async () => {
    await listInspirationVideos({});
    expect(takeFor("trendVideo")).toBe(193);
  });

  it("treats limit 0 and negatives as the default (24) → over-fetch 193", async () => {
    await listInspirationVideos({ limit: 0 });
    expect(takeFor("trendVideo")).toBe(193);

    prismaMock.trendVideo.findMany.mockClear();
    await listInspirationVideos({ limit: -10 });
    expect(takeFor("trendVideo")).toBe(193);
  });

  it("floors a fractional limit before sizing the window", async () => {
    await listInspirationVideos({ limit: 9.9 });
    // floor(9.9) = 9 → window 72 → over-fetch 73.
    expect(takeFor("trendVideo")).toBe(73);
  });

  it("caps the limit at 100 (MAX_LIMIT) → window capped at 240, over-fetch 241", async () => {
    await listInspirationVideos({ limit: 5000 });
    expect(takeFor("trendVideo")).toBe(241);
  });

  it("treats non-finite limits (NaN / Infinity) as the default", async () => {
    await listInspirationVideos({ limit: Number.NaN });
    expect(takeFor("trendVideo")).toBe(193);

    prismaMock.trendVideo.findMany.mockClear();
    await listInspirationVideos({ limit: Number.POSITIVE_INFINITY });
    expect(takeFor("trendVideo")).toBe(193);
  });
});

// ─── filter routing ──────────────────────────────────────────────────────────

describe("filter routing — which source tables get queried", () => {
  it("'all' (default) queries BOTH tables", async () => {
    await listInspirationVideos({});
    expect(prismaMock.trendVideo.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
  });

  it("'trend' queries popular-gated TrendVideo plus the POPULAR-CREATOR pad", async () => {
    // Changed 2026-07-27: TrendVideo selection matches getTrendingFeed —
    // only creators who are CURRENTLY popular (via
    // selectPopularCreatorTrendVideoIds). The pad stays scoped to
    // `creator.isPopular` — it is NOT the whole public-creator library.
    await listInspirationVideos({ type: "trend" });
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(prismaMock.trendVideo.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
    expect(
      prismaMock.trendVideo.findMany.mock.calls[0][0].where,
    ).toMatchObject({ id: { in: ["__gate-open__"] } });
    expect(
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where,
    ).toMatchObject({ creator: { isPopular: true } });
  });

  it("'trend' skips TrendVideo findMany when the popular gate admits nothing", async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    await listInspirationVideos({ type: "trend" });
    expect(prismaMock.trendVideo.findMany).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
  });

  it("'trend' scores a recency-bounded pool, not the whole corpus", async () => {
    await listInspirationVideos({ type: "trend" });
    const trendArgs = prismaMock.trendVideo.findMany.mock.calls[0][0];
    // Same 14-day lookback + 300-row candidate cap getTrendingFeed uses.
    expect(trendArgs.take).toBe(300);
    expect(trendArgs.where.postedAt.gte).toBeInstanceOf(Date);
  });

  it("'public_creator' queries only PublicCreatorVideo", async () => {
    await listInspirationVideos({ type: "public_creator" });
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.trendVideo.findMany).not.toHaveBeenCalled();
  });
});

// ─── merge + total ordering ───────────────────────────────────────────────────

describe("merge + sort across both source tables", () => {
  it("normalises both shapes and pulls platform from creator for PCV rows", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("t1", iso("2026-05-03T00:00:00.000Z")),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcvRow("p1", iso("2026-05-02T00:00:00.000Z"), "YOUTUBE"),
    ]);

    const page = await listInspirationVideos({ limit: 10 });
    expect(page.items).toHaveLength(2);

    const t1 = page.items.find((i) => i.id === "t1")!;
    expect(t1.type).toBe("TREND_VIDEO");
    expect(t1.platform).toBe("TIKTOK");
    expect(t1.title).toBe("trend t1"); // caption → title
    expect(t1.videoUrl).toBe("https://t/t1.mp4"); // mediaUrl → videoUrl
    expect(t1.createdAt).toBe("2026-05-03T00:00:00.000Z");

    const p1 = page.items.find((i) => i.id === "p1")!;
    expect(p1.type).toBe("PUBLIC_CREATOR_VIDEO");
    expect(p1.platform).toBe("YOUTUBE"); // lifted from creator.platform
  });

  it("orders strictly by createdAt DESC across tables", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("older", iso("2026-05-01T00:00:00.000Z")),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcvRow("newer", iso("2026-05-09T00:00:00.000Z")),
    ]);

    const page = await listInspirationVideos({ limit: 10 });
    expect(page.items.map((i) => i.id)).toEqual(["newer", "older"]);
  });

  it("breaks createdAt ties by id DESC (the ms-collision case)", async () => {
    const t = iso("2026-05-05T12:00:00.000Z");
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("aaa", t),
      trendRow("zzz", t),
    ]);

    const page = await listInspirationVideos({ limit: 10 });
    // Same createdAt → higher id first ("zzz" > "aaa" in DESC).
    expect(page.items.map((i) => i.id)).toEqual(["zzz", "aaa"]);
  });

  it("breaks (createdAt,id) ties by type DESC — PUBLIC_CREATOR_VIDEO before TREND_VIDEO", async () => {
    // The whole reason for the tertiary `type` key: an identical (createdAt,id)
    // pair across BOTH tables must still produce a deterministic total order.
    const t = iso("2026-05-05T12:00:00.000Z");
    prismaMock.trendVideo.findMany.mockResolvedValue([trendRow("collide", t)]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([pcvRow("collide", t)]);

    const page = await listInspirationVideos({ limit: 10 });
    expect(page.items).toHaveLength(2);
    // typeRank(PUBLIC_CREATOR_VIDEO)=1 > typeRank(TREND_VIDEO)=0 → PCV first in DESC.
    expect(page.items[0].type).toBe("PUBLIC_CREATOR_VIDEO");
    expect(page.items[1].type).toBe("TREND_VIDEO");
  });
});

// ─── pagination / nextCursor ──────────────────────────────────────────────────

describe("pagination — nextCursor + slice", () => {
  it("returns nextCursor=null and all items when fewer than limit are available", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("t1", iso("2026-05-03T00:00:00.000Z")),
      trendRow("t2", iso("2026-05-02T00:00:00.000Z")),
    ]);
    const page = await listInspirationVideos({ limit: 10 });
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });

  it("emits a nextCursor that resumes EXACTLY after the last returned item", async () => {
    // limit=2, 3 candidates → page 1 is [t1,t2] and the cursor must yield
    // exactly [t3] with no dup and no skip.
    //
    // The cursor now anchors on the WINDOW's first row plus an offset into the
    // window's diversified permutation (the window is re-materialised
    // inclusively on every page), not on the last row returned — so the
    // property to assert is the resumption itself, not the encoded id.
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("t1", iso("2026-05-03T00:00:00.000Z")),
      trendRow("t2", iso("2026-05-02T00:00:00.000Z")),
      trendRow("t3", iso("2026-05-01T00:00:00.000Z")),
    ]);

    const page = await listInspirationVideos({ limit: 2 });
    expect(page.items.map((i) => i.id)).toEqual(["t1", "t2"]);
    expect(page.nextCursor).not.toBeNull();

    const decoded = decodeCursor(page.nextCursor);
    expect(decoded?.offset).toBe(2);
    // Boundary is the window head (t1), read INCLUSIVELY.
    expect(decoded?.id).toBe("t1");
    expect(decoded?.type).toBe("TREND_VIDEO");

    const page2 = await listInspirationVideos({
      cursor: page.nextCursor,
      limit: 2,
    });
    expect(page2.items.map((i) => i.id)).toEqual(["t3"]);
    expect(page2.nextCursor).toBeNull();
  });

  it("never returns more items than the requested limit even when both tables are full", async () => {
    // Each side returns limit+1 rows (the over-fetch). Merged that's 2*(limit+1)
    // candidates; the slice must still be exactly `limit`.
    const trend = Array.from({ length: 6 }, (_, i) =>
      trendRow(`t${i}`, iso(`2026-05-${String(20 - i).padStart(2, "0")}T00:00:00.000Z`)),
    );
    const pcv = Array.from({ length: 6 }, (_, i) =>
      pcvRow(`p${i}`, iso(`2026-05-${String(19 - i).padStart(2, "0")}T12:00:00.000Z`)),
    );
    prismaMock.trendVideo.findMany.mockResolvedValue(trend);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue(pcv);

    const page = await listInspirationVideos({ limit: 5 });
    expect(page.items).toHaveLength(5);
    expect(page.nextCursor).not.toBeNull();
  });

  it("a cursor that decodes is forwarded into the per-source WHERE clauses", async () => {
    const cursor = encodeCursor(
      iso("2026-05-02T00:00:00.000Z"),
      "t2",
      "TREND_VIDEO",
    );
    await listInspirationVideos({ cursor, limit: 10 });

    const trendWhere = (prismaMock.trendVideo.findMany.mock.calls[0][0] as {
      where: unknown;
    }).where;
    // Same-type cursor produces a strict (createdAt,id) < boundary OR-clause.
    expect(trendWhere).toBeDefined();
    expect(JSON.stringify(trendWhere)).toContain("createdAt");
  });

  it("a malformed cursor is ignored — first page returned, WHERE has only the blank-tile filters", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("t1", iso("2026-05-03T00:00:00.000Z")),
    ]);
    const page = await listInspirationVideos({ cursor: "garbage!!!", limit: 10 });
    expect(page.items.map((i) => i.id)).toEqual(["t1"]);
    const where = (prismaMock.trendVideo.findMany.mock.calls[0][0] as {
      where: unknown;
    }).where;
    // No cursor-derived clause survives a malformed cursor — the only
    // conditions left are the always-on blank-tile exclusions.
    expect(where).toEqual({
      thumbnailDeadAt: null,
      thumbnailUrl: { not: null },
    });
  });

  it("excludes blank-tile rows (dead OR absent thumbnail) from BOTH source tables", async () => {
    // thumbnailDeadAt: rows CONFIRMED permanently unrecoverable (2026-07-24).
    // thumbnailUrl null: selfHealingThumbUrl returns null for these, so the
    // card renders "no preview" with nothing to heal (2026-07-26).
    await listInspirationVideos({ limit: 10 });

    expect(prismaMock.trendVideo.findMany.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
      thumbnailUrl: { not: null },
    });
    expect(
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where,
    ).toMatchObject({ thumbnailDeadAt: null, thumbnailUrl: { not: null } });
  });

  it("applies the same blank-tile exclusions on the Trending tab", async () => {
    await listInspirationVideos({ type: "trend", limit: 10 });
    expect(prismaMock.trendVideo.findMany.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
      thumbnailUrl: { not: null },
    });
    expect(
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where,
    ).toMatchObject({ thumbnailDeadAt: null, thumbnailUrl: { not: null } });
  });
});

// ─── empty / degenerate ───────────────────────────────────────────────────────

describe("empty states", () => {
  it("returns an empty page (no cursor) when both tables are empty", async () => {
    const page = await listInspirationVideos({ limit: 10 });
    expect(page.items).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  it("keeps null titles/thumbnails/videoUrls as null in the wire shape", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("t1", iso("2026-05-03T00:00:00.000Z"), {
        caption: null,
        thumbnailUrl: null,
        mediaUrl: null,
      }),
    ]);
    const page = await listInspirationVideos({ limit: 10 });
    expect(page.items[0]).toMatchObject({
      title: null,
      thumbnailUrl: null,
      videoUrl: null,
    });
  });

  it("does not leak the internal _createdAt Date onto returned cards", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("t1", iso("2026-05-03T00:00:00.000Z")),
    ]);
    const page = await listInspirationVideos({ limit: 10 });
    expect(page.items[0]).not.toHaveProperty("_createdAt");
    // createdAt is the ISO string form, not a Date.
    expect(typeof page.items[0].createdAt).toBe("string");
  });
});

describe("self-healing thumbnails (broken-image fix)", () => {
  it("routes a TrendVideo's raw expiring CDN thumbnail through the id-keyed proxy", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("t1", iso("2026-05-03T00:00:00.000Z"), {
        // A raw, soon-to-expire Instagram CDN URL — served raw it 404s.
        thumbnailUrl:
          "https://scontent.cdninstagram.com/v/t51/expired.jpg?_nc_ht=foo",
      }),
    ]);
    const page = await listInspirationVideos({ limit: 10, type: "trend" });
    // The raw CDN URL must NOT leak to the wire — it is replaced by the
    // self-healing proxy keyed by (id, type).
    expect(page.items[0].thumbnailUrl).toBe(
      "/api/thumbnail?id=t1&type=TREND_VIDEO",
    );
  });

  it("routes an EXPIRING PublicCreatorVideo thumbnail through the id-keyed proxy", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        ...pcvRow("p1", iso("2026-05-03T00:00:00.000Z")),
        // Ephemeral signed CDN URL — this is the row that actually needs
        // healing. (This fixture used to be a durable media.rippleugc.com URL,
        // which no longer exercises the proxy path at all: see below.)
        thumbnailUrl: "https://scontent.cdninstagram.com/v/t51/signed.jpg?_nc_ht=x",
      },
    ]);
    const page = await listInspirationVideos({
      limit: 10,
      type: "public_creator",
    });
    expect(page.items[0].thumbnailUrl).toBe(
      "/api/thumbnail?id=p1&type=PUBLIC_CREATOR_VIDEO",
    );
  });

  it("serves an ALREADY-DURABLE PublicCreatorVideo thumbnail straight from the CDN", async () => {
    // Nothing left to heal, so the list must not spend a serverless invocation
    // per tile re-streaming an image our own CDN already serves.
    const durable = "https://media.rippleugc.com/durable.jpg";
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        ...pcvRow("p1", iso("2026-05-03T00:00:00.000Z")),
        thumbnailUrl: durable,
      },
    ]);
    const page = await listInspirationVideos({
      limit: 10,
      type: "public_creator",
    });
    expect(page.items[0].thumbnailUrl).toBe(durable);
    expect(page.items[0].thumbnailUrl).not.toContain("/api/thumbnail");
  });
});

// Type-level sanity: the exported union is what we assume below.
const _typeCheck: InspirationVideoType[] = ["TREND_VIDEO", "PUBLIC_CREATOR_VIDEO"];
void _typeCheck;
