/**
 * Tests for the matched-video sort helper.
 *
 * Each "card" represents a UnifiedVideo group or standalone PlatformPost
 * shown on the campaign page's Posted Videos section. The sort key is
 * MAX(posts[].postedAt) so the card whose freshest member posted most
 * recently appears first, with deterministic id tiebreaking.
 */
import { describe, it, expect } from "vitest";
import {
  sortVideosByMostRecentMatch,
  sortVideosByOldestMatch,
  videoSortScore,
  matchGroupMaxViews,
  matchGroupOldestPostedAt,
  sortMatchGroupsByMostViews,
  sortMatchGroupsByLeastViews,
  sortMatchGroupsByMostRecent,
  sortMatchGroupsByOldest,
} from "@/lib/matching/sort";

function card(
  id: string,
  posts: { postedAt: Date | string | null }[],
  groupPostedAt: Date | string | null = null,
) {
  return { id, postedAt: groupPostedAt, posts };
}

describe("videoSortScore", () => {
  it("returns MAX postedAt across all posts", () => {
    const score = videoSortScore(
      card("a", [
        { postedAt: new Date("2026-05-01T00:00:00Z") },
        { postedAt: new Date("2026-05-05T00:00:00Z") }, // max
        { postedAt: new Date("2026-05-03T00:00:00Z") },
      ]),
    );
    expect(score).toBe(new Date("2026-05-05T00:00:00Z").getTime());
  });

  it("falls back to card.postedAt when all posts have null postedAt", () => {
    const score = videoSortScore(
      card("a", [{ postedAt: null }, { postedAt: null }], new Date("2026-04-01T00:00:00Z")),
    );
    expect(score).toBe(new Date("2026-04-01T00:00:00Z").getTime());
  });

  it("returns 0 when nothing has a timestamp (defensive)", () => {
    expect(videoSortScore(card("a", [{ postedAt: null }], null))).toBe(0);
  });

  it("accepts ISO string postedAt (JSON-serialized API responses)", () => {
    const score = videoSortScore(
      card("a", [
        { postedAt: "2026-05-01T00:00:00.000Z" },
        { postedAt: "2026-05-09T00:00:00.000Z" },
      ]),
    );
    expect(score).toBe(new Date("2026-05-09T00:00:00.000Z").getTime());
  });

  it("treats an unparseable string as 0 rather than NaN", () => {
    const score = videoSortScore(card("a", [{ postedAt: "not a date" }], null));
    expect(score).toBe(0);
  });
});

describe("sortVideosByMostRecentMatch", () => {
  it("returns empty array for empty input", () => {
    expect(sortVideosByMostRecentMatch([])).toEqual([]);
  });

  it("sorts a single-platform card by its own postedAt, newest first", () => {
    const older = card("a", [{ postedAt: new Date("2026-05-01T00:00:00Z") }]);
    const newer = card("b", [{ postedAt: new Date("2026-05-10T00:00:00Z") }]);
    const out = sortVideosByMostRecentMatch([older, newer]);
    expect(out.map((c) => c.id)).toEqual(["b", "a"]);
  });

  it("sorts a multi-platform group by the LATEST member's postedAt", () => {
    // Card A: latest member posted 2026-05-08 (Wednesday on IG).
    // Card B: latest member posted 2026-05-06 (Monday on TikTok).
    // A should come first because its freshest platform appearance is newer.
    const a = card("a", [
      { postedAt: new Date("2026-05-05T00:00:00Z") }, // TikTok Monday
      { postedAt: new Date("2026-05-08T00:00:00Z") }, // IG Wednesday — MAX
    ]);
    const b = card("b", [
      { postedAt: new Date("2026-05-06T00:00:00Z") }, // TikTok Tuesday — MAX
      { postedAt: new Date("2026-05-04T00:00:00Z") }, // IG Sunday
    ]);
    const out = sortVideosByMostRecentMatch([b, a]);
    expect(out.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("a posted-on-one-platform group beats an all-null group", () => {
    const posted = card("posted", [
      { postedAt: new Date("2026-05-01T00:00:00Z") },
      { postedAt: null }, // not yet posted on the other platform
    ]);
    const stillScheduled = card(
      "scheduled",
      [{ postedAt: null }, { postedAt: null }],
      new Date("2025-01-01T00:00:00Z"), // very old fallback timestamp
    );
    const out = sortVideosByMostRecentMatch([stillScheduled, posted]);
    expect(out.map((c) => c.id)).toEqual(["posted", "scheduled"]);
  });

  it("falls back to card.postedAt when posts have no postedAt", () => {
    const a = card("a", [{ postedAt: null }], new Date("2026-05-01T00:00:00Z"));
    const b = card("b", [{ postedAt: null }], new Date("2026-05-05T00:00:00Z"));
    const out = sortVideosByMostRecentMatch([a, b]);
    expect(out.map((c) => c.id)).toEqual(["b", "a"]);
  });

  it("breaks ties on identical sort keys deterministically by id", () => {
    const t = new Date("2026-05-05T12:00:00Z");
    const a = card("a", [{ postedAt: t }]);
    const b = card("b", [{ postedAt: t }]);
    const c = card("c", [{ postedAt: t }]);
    // First run.
    const out1 = sortVideosByMostRecentMatch([a, b, c]);
    // Same input in different order — output order must be identical.
    const out2 = sortVideosByMostRecentMatch([c, a, b]);
    expect(out1.map((x) => x.id)).toEqual(out2.map((x) => x.id));
    // And the order is descending-by-id (b.id.localeCompare(a.id)).
    expect(out1.map((x) => x.id)).toEqual(["c", "b", "a"]);
  });

  it("does not mutate the input array", () => {
    const t = new Date("2026-05-05T00:00:00Z");
    const input = [
      card("a", [{ postedAt: new Date("2026-05-01T00:00:00Z") }]),
      card("b", [{ postedAt: t }]),
    ];
    const before = input.map((c) => c.id);
    sortVideosByMostRecentMatch(input);
    expect(input.map((c) => c.id)).toEqual(before);
  });
});

describe("sortVideosByOldestMatch", () => {
  it("returns oldest-first ordering with ascending id tiebreaker", () => {
    const t = new Date("2026-05-05T12:00:00Z");
    const a = card("a", [{ postedAt: t }]);
    const b = card("b", [{ postedAt: t }]);
    const c = card("c", [{ postedAt: t }]);
    const out = sortVideosByOldestMatch([b, c, a]);
    // Same input would produce the same output regardless of input order.
    expect(out.map((x) => x.id)).toEqual(["a", "b", "c"]);
  });

  it("orders cards ascending by MAX(member.postedAt)", () => {
    const oldest = card("o", [
      { postedAt: new Date("2026-05-01T00:00:00Z") },
      { postedAt: new Date("2026-05-03T00:00:00Z") }, // MAX
    ]);
    const newer = card("n", [{ postedAt: new Date("2026-05-10T00:00:00Z") }]);
    const out = sortVideosByOldestMatch([newer, oldest]);
    expect(out.map((c) => c.id)).toEqual(["o", "n"]);
  });

  it("toggling Newest ↔ Oldest preserves tie-order semantics", () => {
    // The whole reason sortVideosByOldestMatch exists rather than
    // `sortVideosByMostRecentMatch(...).reverse()`: when sort scores are
    // identical, both directions should keep tie-order deterministic — and
    // the reverse trick silently flips id tiebreaker direction on toggle.
    //
    // The contract this test pins:
    //   - Newest: descending by id on tie (b before a)
    //   - Oldest: ascending  by id on tie (a before b)
    // i.e. Oldest is the EXACT reverse of Newest, including ties.
    const t = new Date("2026-05-05T00:00:00Z");
    const items = [
      card("a", [{ postedAt: t }]),
      card("b", [{ postedAt: t }]),
      card("c", [{ postedAt: t }]),
    ];
    const newest = sortVideosByMostRecentMatch(items).map((x) => x.id);
    const oldest = sortVideosByOldestMatch(items).map((x) => x.id);
    expect(newest).toEqual(["c", "b", "a"]);
    expect(oldest).toEqual(["a", "b", "c"]);
    expect([...oldest].reverse()).toEqual(newest);
  });
});

// ─── Match-panel sort helpers ────────────────────────────────────────────────

/** Build a minimal MatchedGroup-shaped object for testing. */
function group(
  id: string,
  posts: { viewCount: number; postedAt: Date | string | null }[],
) {
  return { id, platformPosts: posts };
}

describe("matchGroupMaxViews", () => {
  it("returns the highest viewCount across all platform posts", () => {
    const g = group("a", [
      { viewCount: 100, postedAt: null },
      { viewCount: 5000, postedAt: null },
      { viewCount: 300, postedAt: null },
    ]);
    expect(matchGroupMaxViews(g)).toBe(5000);
  });

  it("returns 0 for a group with no posts", () => {
    expect(matchGroupMaxViews(group("a", []))).toBe(0);
  });

  it("returns 0 when all posts have viewCount 0", () => {
    expect(
      matchGroupMaxViews(group("a", [{ viewCount: 0, postedAt: null }])),
    ).toBe(0);
  });

  it("handles a single-platform group", () => {
    expect(
      matchGroupMaxViews(group("a", [{ viewCount: 42, postedAt: null }])),
    ).toBe(42);
  });
});

describe("matchGroupOldestPostedAt", () => {
  it("returns the MINIMUM postedAt (earliest publish date) across all posts", () => {
    const g = group("a", [
      { viewCount: 0, postedAt: "2026-05-10T00:00:00Z" },
      { viewCount: 0, postedAt: "2026-05-01T00:00:00Z" }, // earliest
      { viewCount: 0, postedAt: "2026-05-05T00:00:00Z" },
    ]);
    expect(matchGroupOldestPostedAt(g)).toBe(
      new Date("2026-05-01T00:00:00Z").getTime(),
    );
  });

  it("returns Infinity when all postedAt values are null (no date available)", () => {
    const g = group("a", [
      { viewCount: 0, postedAt: null },
      { viewCount: 0, postedAt: null },
    ]);
    expect(matchGroupOldestPostedAt(g)).toBe(Infinity);
  });

  it("ignores null entries when at least one post has a date", () => {
    const g = group("a", [
      { viewCount: 0, postedAt: null },
      { viewCount: 0, postedAt: "2026-05-03T00:00:00Z" },
    ]);
    expect(matchGroupOldestPostedAt(g)).toBe(
      new Date("2026-05-03T00:00:00Z").getTime(),
    );
  });

  it("accepts ISO string dates (JSON-serialised API responses)", () => {
    const g = group("a", [
      { viewCount: 0, postedAt: "2026-04-15T12:00:00.000Z" },
    ]);
    expect(matchGroupOldestPostedAt(g)).toBe(
      new Date("2026-04-15T12:00:00.000Z").getTime(),
    );
  });
});

describe("sortMatchGroupsByMostViews", () => {
  it("returns empty array for empty input", () => {
    expect(sortMatchGroupsByMostViews([])).toEqual([]);
  });

  it("sorts by MAX viewCount across platform posts, highest first", () => {
    const low = group("low", [
      { viewCount: 50, postedAt: null },
      { viewCount: 200, postedAt: null },
    ]);
    const high = group("high", [
      { viewCount: 10000, postedAt: null },
      { viewCount: 500, postedAt: null },
    ]);
    const mid = group("mid", [{ viewCount: 1500, postedAt: null }]);
    const out = sortMatchGroupsByMostViews([low, mid, high]);
    expect(out.map((g) => g.id)).toEqual(["high", "mid", "low"]);
  });

  it("a group with zero views sorts to the bottom", () => {
    const noViews = group("z", [{ viewCount: 0, postedAt: null }]);
    const someViews = group("a", [{ viewCount: 1, postedAt: null }]);
    const out = sortMatchGroupsByMostViews([noViews, someViews]);
    expect(out.map((g) => g.id)).toEqual(["a", "z"]);
  });

  it("breaks ties deterministically by id (descending)", () => {
    const a = group("a", [{ viewCount: 100, postedAt: null }]);
    const b = group("b", [{ viewCount: 100, postedAt: null }]);
    const c = group("c", [{ viewCount: 100, postedAt: null }]);
    const out = sortMatchGroupsByMostViews([a, c, b]);
    expect(out.map((g) => g.id)).toEqual(["c", "b", "a"]);
  });

  it("does not mutate the input array", () => {
    const input = [
      group("b", [{ viewCount: 200, postedAt: null }]),
      group("a", [{ viewCount: 500, postedAt: null }]),
    ];
    const before = input.map((g) => g.id);
    sortMatchGroupsByMostViews(input);
    expect(input.map((g) => g.id)).toEqual(before);
  });
});

describe("sortMatchGroupsByLeastViews", () => {
  it("sorts by MAX viewCount ascending (lowest first)", () => {
    const low = group("low", [{ viewCount: 10, postedAt: null }]);
    const high = group("high", [{ viewCount: 9000, postedAt: null }]);
    const out = sortMatchGroupsByLeastViews([high, low]);
    expect(out.map((g) => g.id)).toEqual(["low", "high"]);
  });

  it("breaks ties deterministically by id (ascending)", () => {
    const a = group("a", [{ viewCount: 50, postedAt: null }]);
    const b = group("b", [{ viewCount: 50, postedAt: null }]);
    const out = sortMatchGroupsByLeastViews([b, a]);
    expect(out.map((g) => g.id)).toEqual(["a", "b"]);
  });
});

describe("sortMatchGroupsByMostRecent", () => {
  it("sorts by MIN(postedAt) descending (most-recently-published first)", () => {
    // Group A: first published 2026-05-03 (MIN); Group B: first published 2026-05-01.
    // A is more recent, so A should come first.
    const a = group("a", [
      { viewCount: 0, postedAt: "2026-05-03T00:00:00Z" },
      { viewCount: 0, postedAt: "2026-05-06T00:00:00Z" },
    ]);
    const b = group("b", [
      { viewCount: 0, postedAt: "2026-05-01T00:00:00Z" }, // older MIN
      { viewCount: 0, postedAt: "2026-05-07T00:00:00Z" },
    ]);
    const out = sortMatchGroupsByMostRecent([b, a]);
    expect(out.map((g) => g.id)).toEqual(["a", "b"]);
  });

  it("groups with no date sort last", () => {
    const dated = group("dated", [{ viewCount: 0, postedAt: "2026-01-01T00:00:00Z" }]);
    const undated = group("undated", [{ viewCount: 0, postedAt: null }]);
    const out = sortMatchGroupsByMostRecent([undated, dated]);
    expect(out.map((g) => g.id)).toEqual(["dated", "undated"]);
  });

  it("breaks ties by id descending", () => {
    const t = "2026-05-05T00:00:00Z";
    const a = group("a", [{ viewCount: 0, postedAt: t }]);
    const b = group("b", [{ viewCount: 0, postedAt: t }]);
    const out = sortMatchGroupsByMostRecent([a, b]);
    expect(out.map((g) => g.id)).toEqual(["b", "a"]);
  });
});

describe("sortMatchGroupsByOldest", () => {
  it("sorts by MIN(postedAt) ascending (earliest-published first)", () => {
    const older = group("older", [
      { viewCount: 0, postedAt: "2026-04-01T00:00:00Z" },
      { viewCount: 0, postedAt: "2026-05-10T00:00:00Z" },
    ]);
    const newer = group("newer", [
      { viewCount: 0, postedAt: "2026-05-01T00:00:00Z" },
      { viewCount: 0, postedAt: "2026-05-15T00:00:00Z" },
    ]);
    const out = sortMatchGroupsByOldest([newer, older]);
    expect(out.map((g) => g.id)).toEqual(["older", "newer"]);
  });

  it("groups with no date sort last (after all dated groups)", () => {
    const dated = group("dated", [{ viewCount: 0, postedAt: "2026-01-01T00:00:00Z" }]);
    const undated = group("undated", [{ viewCount: 0, postedAt: null }]);
    const out = sortMatchGroupsByOldest([undated, dated]);
    expect(out.map((g) => g.id)).toEqual(["dated", "undated"]);
  });

  it("breaks ties by id ascending", () => {
    const t = "2026-05-05T00:00:00Z";
    const a = group("a", [{ viewCount: 0, postedAt: t }]);
    const b = group("b", [{ viewCount: 0, postedAt: t }]);
    const out = sortMatchGroupsByOldest([b, a]);
    expect(out.map((g) => g.id)).toEqual(["a", "b"]);
  });
});
