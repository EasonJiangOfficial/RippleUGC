/**
 * Creators-hub domain rules — the decisions the consolidated "All creators"
 * section is built on.
 *
 * These are the three things the owner asked for that are not layout:
 *   1. the connected-vs-external GROUPING predicate,
 *   2. the SORT options that set the refresh order,
 *   3. the TAGS each creator carries.
 * Plus the refresh-eligibility rule that widens refreshing beyond the 50-row
 * slice the old admin list could reach.
 */
import { describe, it, expect } from "vitest";
import {
  CREATOR_SORTS,
  DEFAULT_CREATOR_SORT,
  canPromoteCreator,
  canRefreshCreator,
  creatorGroup,
  creatorTags,
  isCreatorSortKey,
  promotionEmptyCardWarning,
  refreshableIds,
  sortCreators,
  type CreatorHubRow,
} from "../creator-hub";

function row(overrides: Partial<CreatorHubRow> = {}): CreatorHubRow {
  return {
    id: "c1",
    platform: "TIKTOK",
    username: "alpha",
    displayName: null,
    source: "ADMIN",
    sourcedFromConnectedAccountId: null,
    autoActive: true,
    isPopular: false,
    excludedByAdmin: false,
    promotedByAdmin: false,
    maxVideoViews: 0,
    videoCount: 0,
    usedByCampaigns: 0,
    lastScrapedAt: "2026-07-01T00:00:00.000Z",
    scrapeError: null,
    nicheName: null,
    ...overrides,
  };
}

// ─── Grouping ───────────────────────────────────────────────────────────────

describe("creatorGroup", () => {
  it("groups a PLATFORM-sourced row as connected-through-Ripple", () => {
    expect(creatorGroup({ source: "PLATFORM" })).toBe("connected");
  });

  it("groups an ADMIN-curated row as external", () => {
    expect(creatorGroup({ source: "ADMIN" })).toBe("external");
  });

  it("still groups a PLATFORM row as connected after the FK is nulled", () => {
    // sourcedFromConnectedAccountId is onDelete: SetNull, so a live
    // platform row can legitimately carry no account id.
    expect(
      creatorGroup({
        source: "PLATFORM",
        sourcedFromConnectedAccountId: null,
      }),
    ).toBe("connected");
  });

  it("treats a row carrying a connected-account id as connected even if source says ADMIN", () => {
    // Defensive second signal: an id can only be there if the row was
    // auto-sourced, so showing it among the curated handles would be a lie.
    expect(
      creatorGroup({
        source: "ADMIN",
        sourcedFromConnectedAccountId: "acct_1",
      }),
    ).toBe("connected");
  });

  it("partitions a mixed list with no row landing in both groups", () => {
    const rows = [
      row({ id: "a", source: "PLATFORM" }),
      row({ id: "b", source: "ADMIN" }),
      row({ id: "c", source: "ADMIN", sourcedFromConnectedAccountId: "x" }),
    ];
    const connected = rows.filter((r) => creatorGroup(r) === "connected");
    const external = rows.filter((r) => creatorGroup(r) === "external");
    expect(connected.map((r) => r.id)).toEqual(["a", "c"]);
    expect(external.map((r) => r.id)).toEqual(["b"]);
    expect(connected.length + external.length).toBe(rows.length);
  });
});

// ─── Sorting ────────────────────────────────────────────────────────────────

describe("sortCreators", () => {
  it("defaults to the refresh-priority order", () => {
    expect(DEFAULT_CREATOR_SORT).toBe("stalest");
    expect(isCreatorSortKey("stalest")).toBe(true);
    expect(isCreatorSortKey("nonsense")).toBe(false);
  });

  it("puts NEVER-SCRAPED creators first under 'stalest'", () => {
    // The whole point: a creator with no lastScrapedAt is the most urgent
    // refresh candidate, not the least.
    const rows = [
      row({ id: "old", username: "old", lastScrapedAt: "2020-01-01T00:00:00.000Z" }),
      row({ id: "never", username: "never", lastScrapedAt: null }),
      row({ id: "new", username: "new", lastScrapedAt: "2026-07-20T00:00:00.000Z" }),
    ];
    expect(sortCreators(rows, "stalest").map((r) => r.id)).toEqual([
      "never",
      "old",
      "new",
    ]);
  });

  it("mirrors that order under 'freshest', pushing never-scraped last", () => {
    const rows = [
      row({ id: "old", username: "old", lastScrapedAt: "2020-01-01T00:00:00.000Z" }),
      row({ id: "never", username: "never", lastScrapedAt: null }),
      row({ id: "new", username: "new", lastScrapedAt: "2026-07-20T00:00:00.000Z" }),
    ];
    expect(sortCreators(rows, "freshest").map((r) => r.id)).toEqual([
      "new",
      "old",
      "never",
    ]);
  });

  it("orders by highest single-video views under 'views'", () => {
    const rows = [
      row({ id: "mid", username: "mid", maxVideoViews: 10_000 }),
      row({ id: "top", username: "top", maxVideoViews: 900_000 }),
      row({ id: "low", username: "low", maxVideoViews: 12 }),
    ];
    expect(sortCreators(rows, "views").map((r) => r.id)).toEqual([
      "top",
      "mid",
      "low",
    ]);
  });

  it("orders by corpus size under 'videos'", () => {
    const rows = [
      row({ id: "few", username: "few", videoCount: 2 }),
      row({ id: "many", username: "many", videoCount: 90 }),
    ];
    expect(sortCreators(rows, "videos").map((r) => r.id)).toEqual([
      "many",
      "few",
    ]);
  });

  it("puts failing creators first under 'errors', stalest within each bucket", () => {
    const rows = [
      row({ id: "ok-old", username: "a", lastScrapedAt: "2021-01-01T00:00:00.000Z" }),
      row({
        id: "err-new",
        username: "b",
        scrapeError: "boom",
        lastScrapedAt: "2026-07-20T00:00:00.000Z",
      }),
      row({
        id: "err-old",
        username: "c",
        scrapeError: "boom",
        lastScrapedAt: "2020-01-01T00:00:00.000Z",
      }),
    ];
    expect(sortCreators(rows, "errors").map((r) => r.id)).toEqual([
      "err-old",
      "err-new",
      "ok-old",
    ]);
  });

  it("orders alphabetically under 'handle'", () => {
    const rows = [
      row({ id: "3", username: "zeta" }),
      row({ id: "1", username: "alpha" }),
      row({ id: "2", username: "mike" }),
    ];
    expect(sortCreators(rows, "handle").map((r) => r.username)).toEqual([
      "alpha",
      "mike",
      "zeta",
    ]);
  });

  it("is TOTAL — ties break on (username, id) so the order never wobbles", () => {
    // "Refresh top 20" takes a prefix of this list; a non-deterministic order
    // would target a different 20 on every click.
    const tied = [
      row({ id: "z", username: "same", lastScrapedAt: null }),
      row({ id: "a", username: "same", lastScrapedAt: null }),
      row({ id: "m", username: "other", lastScrapedAt: null }),
    ];
    const once = sortCreators(tied, "stalest").map((r) => r.id);
    const twice = sortCreators([...tied].reverse(), "stalest").map((r) => r.id);
    expect(once).toEqual(["m", "a", "z"]);
    expect(twice).toEqual(once);
  });

  it("never mutates the caller's array", () => {
    const rows = [
      row({ id: "b", username: "b" }),
      row({ id: "a", username: "a" }),
    ];
    sortCreators(rows, "handle");
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("handles every declared sort key", () => {
    for (const option of CREATOR_SORTS) {
      expect(sortCreators([row()], option.key)).toHaveLength(1);
    }
  });
});

// ─── Tags ───────────────────────────────────────────────────────────────────

describe("creatorTags", () => {
  it("gives a plain creator no tags at all", () => {
    expect(creatorTags(row())).toEqual([]);
  });

  it("tags a Facebook creator as having no scraper", () => {
    const tags = creatorTags(row({ platform: "FACEBOOK" }));
    expect(tags.map((t) => t.key)).toContain("no-scraper");
  });

  it("does NOT tag a YouTube creator as having no scraper any more", () => {
    // The Data API v3 source landed 2026-09-02; the badge would now be lying.
    expect(creatorTags(row({ platform: "YOUTUBE" })).map((t) => t.key)).not.toContain(
      "no-scraper",
    );
  });

  it("does not tag an Instagram creator as having no scraper", () => {
    expect(creatorTags(row({ platform: "INSTAGRAM" })).map((t) => t.key)).not.toContain(
      "no-scraper",
    );
  });

  it("surfaces a scrape error FIRST and carries the message in the tooltip", () => {
    const tags = creatorTags(row({ scrapeError: "rate limited" }));
    expect(tags[0].key).toBe("error");
    expect(tags[0].tone).toBe("danger");
    expect(tags[0].title).toContain("rate limited");
  });

  it("tags popular, excluded and niche membership", () => {
    const tags = creatorTags(
      row({ isPopular: true, excludedByAdmin: true, nicheName: "Fitness" }),
    );
    const keys = tags.map((t) => t.key);
    expect(keys).toContain("popular");
    expect(keys).toContain("excluded");
    expect(keys).toContain("niche");
    expect(tags.find((t) => t.key === "niche")?.label).toBe("Fitness");
  });

  it("pluralises the campaign count and omits the tag at zero", () => {
    expect(
      creatorTags(row({ usedByCampaigns: 1 })).find((t) => t.key === "campaigns")
        ?.label,
    ).toBe("1 UGC deal");
    expect(
      creatorTags(row({ usedByCampaigns: 4 })).find((t) => t.key === "campaigns")
        ?.label,
    ).toBe("4 UGC deals");
    expect(
      creatorTags(row({ usedByCampaigns: 0 })).map((t) => t.key),
    ).not.toContain("campaigns");
  });

  it("flags a disconnected CONNECTED row but never an external one", () => {
    expect(
      creatorTags(row({ source: "PLATFORM", autoActive: false })).map((t) => t.key),
    ).toContain("disconnected");
    // autoActive is meaningless on an ADMIN row — it is always true and says
    // nothing about a connection that never existed.
    expect(
      creatorTags(row({ source: "ADMIN", autoActive: false })).map((t) => t.key),
    ).not.toContain("disconnected");
  });

  it("gives every tag a unique React key", () => {
    const tags = creatorTags(
      row({
        platform: "YOUTUBE",
        scrapeError: "x",
        isPopular: true,
        excludedByAdmin: true,
        usedByCampaigns: 2,
        nicheName: "Beauty",
      }),
    );
    expect(new Set(tags.map((t) => t.key)).size).toBe(tags.length);
  });
});

// ─── Refresh eligibility ────────────────────────────────────────────────────

describe("refresh eligibility", () => {
  it("allows refreshing a creator in EITHER group", () => {
    // The widening: the old admin list showed the 50 most-recently-scraped
    // rows, so most connected accounts were simply unreachable. Group is not
    // a refresh restriction.
    expect(canRefreshCreator(row({ source: "PLATFORM", platform: "TIKTOK" }))).toBe(
      true,
    );
    expect(canRefreshCreator(row({ source: "ADMIN", platform: "INSTAGRAM" }))).toBe(
      true,
    );
  });

  it("refuses platforms the worker has no source for", () => {
    expect(canRefreshCreator({ platform: "FACEBOOK" })).toBe(false);
  });

  it("ALLOWS YouTube — it has the Data API v3 source", () => {
    expect(canRefreshCreator({ platform: "YOUTUBE" })).toBe(true);
  });

  it("takes the batch from the FRONT of the current order", () => {
    const rows = sortCreators(
      [
        row({ id: "b", username: "b", lastScrapedAt: "2026-01-01T00:00:00.000Z" }),
        row({ id: "a", username: "a", lastScrapedAt: null }),
        row({ id: "c", username: "c", lastScrapedAt: "2026-06-01T00:00:00.000Z" }),
      ],
      "stalest",
    );
    expect(refreshableIds(rows, 2)).toEqual(["a", "b"]);
  });

  it("skips unrefreshable rows instead of letting them eat the batch budget", () => {
    const rows = [
      row({ id: "fb1", username: "f1", platform: "FACEBOOK" }),
      row({ id: "fb2", username: "f2", platform: "FACEBOOK" }),
      row({ id: "tt", username: "t", platform: "TIKTOK" }),
      row({ id: "ig", username: "i", platform: "INSTAGRAM" }),
    ];
    expect(refreshableIds(rows, 2)).toEqual(["tt", "ig"]);
  });

  it("includes YouTube rows in the batch now that they can refresh", () => {
    const rows = [
      row({ id: "yt", username: "y", platform: "YOUTUBE" }),
      row({ id: "tt", username: "t", platform: "TIKTOK" }),
    ];
    expect(refreshableIds(rows, 2)).toEqual(["yt", "tt"]);
  });

  it("returns an empty batch when nothing is refreshable", () => {
    expect(refreshableIds([row({ platform: "FACEBOOK" })], 10)).toEqual([]);
  });
});

// ─── Per-row promotion (owner ask 2026-07-26) ───────────────────────────────

describe("canPromoteCreator", () => {
  it("offers the control on an ordinary non-popular creator", () => {
    expect(canPromoteCreator(row())).toBe(true);
  });

  it("offers it on a REMOVED creator — promoting is how you undo a removal", () => {
    expect(canPromoteCreator(row({ excludedByAdmin: true }))).toBe(true);
  });

  it("hides it once the creator is popular", () => {
    expect(
      canPromoteCreator(row({ isPopular: true, promotedByAdmin: true })),
    ).toBe(false);
  });

  it("hides it on a promoted-but-paused row (the promotion already exists)", () => {
    // PLATFORM row whose connected account went away: promotedByAdmin holds,
    // isPopular is false. Offering "Promote" would be a no-op that looks like
    // it should fix something.
    expect(
      canPromoteCreator(row({ isPopular: false, promotedByAdmin: true })),
    ).toBe(false);
  });
});

describe("promotionEmptyCardWarning", () => {
  it("warns for a no-source platform with zero videos (a permanently empty card)", () => {
    const warning = promotionEmptyCardWarning(
      row({ platform: "FACEBOOK", videoCount: 0 }),
    );
    expect(warning).toBeTruthy();
    expect(warning).toMatch(/FACEBOOK/);
    expect(warning).toMatch(/0 videos/);
  });

  it("does NOT warn for a no-source platform that already has videos", () => {
    expect(
      promotionEmptyCardWarning(row({ platform: "FACEBOOK", videoCount: 7 })),
    ).toBeNull();
  });

  it("does NOT warn for a zero-video YouTube row — the API source will fill it", () => {
    expect(
      promotionEmptyCardWarning(row({ platform: "YOUTUBE", videoCount: 0 })),
    ).toBeNull();
  });

  it("does NOT warn for a scrapable platform with zero videos (the scrape will fill it)", () => {
    expect(
      promotionEmptyCardWarning(row({ platform: "TIKTOK", videoCount: 0 })),
    ).toBeNull();
  });

  it("does NOT warn for a scrapable platform with videos", () => {
    expect(
      promotionEmptyCardWarning(row({ platform: "INSTAGRAM", videoCount: 3 })),
    ).toBeNull();
  });
});
