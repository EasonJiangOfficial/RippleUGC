import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreator: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  buildPopularCreatorTrendVideoIdQuery,
  popularCreatorExistsSql,
  isFromPopularCreator,
  loadPopularCreatorKeys,
  normalisePopularHandle,
  popularCreatorKey,
  selectPopularCreatorTrendVideoIds,
} from "@/lib/inspiration/trending-creator-filter";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([]);
});

describe("normalisePopularHandle", () => {
  it("folds case and strips surrounding whitespace", () => {
    // The exact damage measured in PublicCreator.username: Title Case rows
    // forked from lowercase ones, plus untrimmed YouTube channel titles like
    // "Lokiemployed " (trailing space).
    expect(normalisePopularHandle("Rence")).toBe("rence");
    expect(normalisePopularHandle("Lokiemployed ")).toBe("lokiemployed");
    expect(normalisePopularHandle("  Eason Jiang ")).toBe("eason jiang");
  });
});

describe("popularCreatorKey / isFromPopularCreator", () => {
  it("matches across case and whitespace differences", () => {
    const keys = new Set([popularCreatorKey("TIKTOK", "Rence")]);
    expect(isFromPopularCreator(keys, "TIKTOK", "rence")).toBe(true);
    expect(isFromPopularCreator(keys, "TIKTOK", " RENCE ")).toBe(true);
  });

  it("does NOT match the same handle on a different platform", () => {
    // @f1 on TikTok and @f1 on Instagram are different accounts — a handle is
    // only unique within a platform.
    const keys = new Set([popularCreatorKey("TIKTOK", "f1")]);
    expect(isFromPopularCreator(keys, "INSTAGRAM", "f1")).toBe(false);
  });

  it("rejects a handle that is not in the popular set", () => {
    const keys = new Set([popularCreatorKey("TIKTOK", "rence")]);
    // The four handles that triggered the owner's ruling.
    for (const h of ["f1", "skynews", "bleacherreport", "bbnaija"]) {
      expect(isFromPopularCreator(keys, "TIKTOK", h)).toBe(false);
    }
  });

  it("rejects an empty or missing handle", () => {
    const keys = new Set([popularCreatorKey("TIKTOK", "rence")]);
    expect(isFromPopularCreator(keys, "TIKTOK", null)).toBe(false);
    expect(isFromPopularCreator(keys, "TIKTOK", "")).toBe(false);
    // "unknown" is the literal ingest fallback for a video with no handle —
    // it must never pass the gate.
    expect(isFromPopularCreator(keys, "TIKTOK", "unknown")).toBe(false);
  });
});

describe("loadPopularCreatorKeys", () => {
  it("reads ONLY currently-popular creators, live (no cache)", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { platform: "TIKTOK", username: "Rence" },
      { platform: "INSTAGRAM", username: "studywithjess" },
    ]);

    const keys = await loadPopularCreatorKeys();
    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith({
      where: { isPopular: true },
      select: { platform: true, username: true },
    });
    expect(isFromPopularCreator(keys, "TIKTOK", "rence")).toBe(true);
    expect(isFromPopularCreator(keys, "INSTAGRAM", "studywithjess")).toBe(true);

    // A creator demoted between calls disappears on the very next read — the
    // whole reason this is a live join and not a denormalized flag.
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { platform: "INSTAGRAM", username: "studywithjess" },
    ]);
    const after = await loadPopularCreatorKeys();
    expect(isFromPopularCreator(after, "TIKTOK", "rence")).toBe(false);
  });
});

describe("buildPopularCreatorTrendVideoIdQuery", () => {
  const sqlOf = (nicheId?: string) =>
    buildPopularCreatorTrendVideoIdQuery({
      since: new Date("2026-07-12T00:00:00Z"),
      nicheId,
      limit: 300,
    });

  it("restricts to creators that are CURRENTLY popular", () => {
    const q = sqlOf();
    expect(q.sql).toContain(`"PublicCreator"`);
    expect(q.sql).toContain(`pc."isPopular" = true`);
  });

  it("matches on lower(btrim(...)) on BOTH sides, scoped by platform", () => {
    // The load-bearing predicate. An exact-equality match would silently drop
    // popular creators whose surviving corpus row is the Title-Case one (74
    // such case-collision pairs exist), and dropping the platform scope would
    // let @f1 on one platform vouch for @f1 on another.
    const q = sqlOf();
    expect(q.sql).toContain(`lower(btrim(pc."username"))`);
    expect(q.sql).toContain(`lower(btrim(tv."creatorHandle"))`);
    expect(q.sql).toContain(`pc."platform" = tv."platform"`);
  });

  it("uses EXISTS, not a join, so a duplicated creator cannot double-count", () => {
    // PublicCreator holds 74 case-collision duplicate pairs. An inner join
    // would emit one row per matching creator, so one video from a duplicated
    // creator would burn two slots of the LIMIT.
    const q = sqlOf();
    expect(q.sql).toContain("EXISTS");
    expect(q.sql).not.toContain("JOIN");
  });

  it("keeps the recency, dead-thumbnail and limit bounds, newest first", () => {
    const q = sqlOf();
    expect(q.sql).toContain(`tv."postedAt" >=`);
    expect(q.sql).toContain(`tv."thumbnailDeadAt" IS NULL`);
    expect(q.sql).toContain(`ORDER BY tv."postedAt" DESC`);
    expect(q.sql).toContain("LIMIT");
    expect(q.values).toContain(300);
  });

  it("adds the niche predicate only when a niche is requested", () => {
    expect(sqlOf().sql).not.toContain(`tv."nicheId"`);
    const scoped = sqlOf("niche-1");
    expect(scoped.sql).toContain(`tv."nicheId" =`);
    expect(scoped.values).toContain("niche-1");
  });

  it("parameterises every caller-supplied value (no interpolation)", () => {
    const scoped = sqlOf("niche-1");
    expect(scoped.sql).not.toContain("niche-1");
    expect(scoped.values).toEqual([
      new Date("2026-07-12T00:00:00Z"),
      "niche-1",
      300,
    ]);
  });
});

describe("selectPopularCreatorTrendVideoIds", () => {
  it("returns the ids the query produced", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ id: "tv1" }, { id: "tv2" }]);
    const ids = await selectPopularCreatorTrendVideoIds({
      since: new Date(),
      limit: 300,
    });
    expect(ids).toEqual(["tv1", "tv2"]);
  });

  it("returns an empty array when no row clears the gate", async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    expect(
      await selectPopularCreatorTrendVideoIds({ since: new Date(), limit: 300 }),
    ).toEqual([]);
  });
});

// ─── The shared predicate fragment (extracted 2026-07-29) ───────────────────
// `popularCreatorExistsSql` is now the SINGLE definition of "this video's
// creator is popular", used by both the Trending Now feed's id-prefilter and
// the Ask agent's pgvector retrieval. These tests pin the fragment itself so a
// drift in either consumer is caught here.
describe("popularCreatorExistsSql", () => {
  it("emits an EXISTS semi-join over currently-popular creators", () => {
    const sql = popularCreatorExistsSql("tv").sql;
    expect(sql).toContain("EXISTS");
    expect(sql).toContain(`"PublicCreator"`);
    expect(sql).toContain(`pc."isPopular" = true`);
    expect(sql).not.toContain("JOIN");
  });

  it("folds case and whitespace on BOTH sides and scopes by platform", () => {
    const sql = popularCreatorExistsSql("tv").sql;
    expect(sql).toContain(`lower(btrim(pc."username"))`);
    expect(sql).toContain(`lower(btrim(tv."creatorHandle"))`);
    expect(sql).toContain(`pc."platform" = tv."platform"`);
  });

  it("adapts to the caller's row alias", () => {
    const sql = popularCreatorExistsSql(`"TrendVideo"`).sql;
    expect(sql).toContain(`pc."platform" = "TrendVideo"."platform"`);
    expect(sql).toContain(`lower(btrim("TrendVideo"."creatorHandle"))`);
  });

  it("adds a bound campaign-attachment predicate only when campaigns are given", () => {
    const without = popularCreatorExistsSql("tv");
    expect(without.sql).not.toContain("popularCampaignId");
    expect(without.values).toEqual([]);

    // An EMPTY set must behave like "no filter", never like "match nothing".
    const empty = popularCreatorExistsSql("tv", { campaignIds: [] });
    expect(empty.sql).not.toContain("popularCampaignId");

    const withCampaigns = popularCreatorExistsSql("tv", {
      campaignIds: ["c1", "c2"],
    });
    expect(withCampaigns.sql).toContain(`pc."popularCampaignId" IN (`);
    expect(withCampaigns.sql).not.toContain("c1");
    expect(withCampaigns.values).toEqual(["c1", "c2"]);
  });

  it("is the predicate the feed's id-prefilter actually uses (no second copy)", () => {
    const fragment = popularCreatorExistsSql("tv").sql.replace(/\s+/g, " ").trim();
    const feed = buildPopularCreatorTrendVideoIdQuery({
      since: new Date("2026-07-01"),
      limit: 10,
    }).sql.replace(/\s+/g, " ");
    expect(feed).toContain(fragment);
  });
});
