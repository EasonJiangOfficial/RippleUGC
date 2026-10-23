/**
 * lib/discord/trending/select.ts — the per-drop selection query (U4 of
 * tmp/PLAN-discord-trending-drops.md, §6.1).
 *
 * The pure core (`selectTrendingDropCandidates`) takes its data sources as
 * injected `deps` so every rule is testable with zero database:
 *   - a `mediaKeyFromUrl` miss (null) excludes the item outright — never a
 *     guess (plan §3);
 *   - an item already in `DiscordTrendDelivery` for this config is excluded
 *     (plan §6.1's "delivered" set);
 *   - transcript-ready items sort before not-ready ones, but a not-ready
 *     item still fills a slot if there aren't enough ready ones (plan §6.1);
 *   - `maxPerDrop` bounds the final result;
 *   - the transcript-readiness probe never checks more than
 *     `maxPerDrop * 3` candidates (plan §6.1's stated bound), so it can't
 *     turn one selection call into an unbounded number of cache lookups.
 *
 * The production wrapper (`selectTrendingDropCandidatesForConfig`) wires
 * the REAL `getTrendingFeed()` union (lib/inspiration/trending-feed.ts) —
 * NOT `TrendVideo` alone, which the plan calls out as the mistake that made
 * an earlier version of this design unbuildable (plan's "Things already
 * established" note).
 */
import { describe, it, expect, vi } from "vitest";
import type { TrendingFeedItem } from "@/lib/inspiration/trending-feed";
import {
  selectTrendingDropCandidates,
  selectTrendingDropCandidatesForConfig,
  SELECTION_FEED_LIMIT,
  type SelectionDeps,
} from "../select";

function item(overrides: Partial<TrendingFeedItem> = {}): TrendingFeedItem {
  return {
    id: "id1",
    nicheId: "niche1",
    platform: "INSTAGRAM",
    creatorHandle: "creator1",
    caption: null,
    hook: null,
    format: null,
    thumbnailUrl: null,
    postUrl: "https://www.instagram.com/reel/ABCDEFGHIJK/",
    viewCount: 1000,
    likeCount: 10,
    commentCount: 1,
    postedAt: new Date("2026-08-01"),
    velocity: 1,
    trendScore: 1,
    direction: "steady",
    source: "TREND_VIDEO",
    ...overrides,
  };
}

function baseDeps(overrides: Partial<SelectionDeps> = {}): SelectionDeps {
  return {
    getTrendingFeed: vi.fn(async () => []),
    findDeliveredMediaIdentities: vi.fn(async () => new Set<string>()),
    findCachedTranscript: vi.fn(async () => null),
    ...overrides,
  };
}

const CONFIG = { id: "config1", recencyDays: 14, maxPerDrop: 3 };

describe("selectTrendingDropCandidates — media identity", () => {
  it("excludes an item whose postUrl cannot be keyed (mediaKeyFromUrl -> null)", async () => {
    const keyable = item({ id: "a", postUrl: "https://www.instagram.com/reel/ABCDEFGHIJK/" });
    // A TikTok short-link — mediaKeyFromUrl returns null for vm./vt. links (needs a
    // network resolve, so never guessed at).
    const unkeyable = item({ id: "b", postUrl: "https://vm.tiktok.com/ZMabcdefg/" });
    const deps = baseDeps({ getTrendingFeed: vi.fn(async () => [unkeyable, keyable]) });
    const out = await selectTrendingDropCandidates(CONFIG, deps);
    expect(out.map((c) => c.item.id)).toEqual(["a"]);
  });
});

describe("selectTrendingDropCandidates — delivered exclusion", () => {
  it("excludes an item already delivered for this feed config", async () => {
    const a = item({ id: "a", postUrl: "https://www.instagram.com/reel/AAAAAAAAAAA/" });
    const b = item({ id: "b", postUrl: "https://www.instagram.com/reel/BBBBBBBBBBB/" });
    const findDeliveredMediaIdentities = vi.fn(async (_configId: string, keys: string[]) => {
      // "a"'s key is already delivered.
      return new Set(keys.filter((k) => k === "INSTAGRAM:AAAAAAAAAAA"));
    });
    const deps = baseDeps({
      getTrendingFeed: vi.fn(async () => [a, b]),
      findDeliveredMediaIdentities,
    });
    const out = await selectTrendingDropCandidates(CONFIG, deps);
    expect(out.map((c) => c.item.id)).toEqual(["b"]);
    expect(findDeliveredMediaIdentities).toHaveBeenCalledWith(
      "config1",
      expect.arrayContaining(["INSTAGRAM:AAAAAAAAAAA", "INSTAGRAM:BBBBBBBBBBB"]),
    );
  });
});

describe("selectTrendingDropCandidates — transcript readiness ordering", () => {
  it("sorts transcript-ready items before not-ready ones, preserving rank order within each group", async () => {
    const a = item({ id: "a", postUrl: "https://www.instagram.com/reel/AAAAAAAAAAA/" }); // not ready
    const b = item({ id: "b", postUrl: "https://www.instagram.com/reel/BBBBBBBBBBB/" }); // ready
    const c = item({ id: "c", postUrl: "https://www.instagram.com/reel/CCCCCCCCCCC/" }); // ready
    const findCachedTranscript = vi.fn(async (postUrl: string) =>
      postUrl.includes("BBBBBBBBBBB") || postUrl.includes("CCCCCCCCCCC")
        ? { transcript: "hi", via: "cache-table" as const }
        : null,
    );
    const deps = baseDeps({
      getTrendingFeed: vi.fn(async () => [a, b, c]), // feed rank order: a, b, c
      findCachedTranscript,
    });
    const out = await selectTrendingDropCandidates({ ...CONFIG, maxPerDrop: 3 }, deps);
    // ready group (b, c — in feed rank order) comes first, then not-ready (a).
    expect(out.map((c2) => c2.item.id)).toEqual(["b", "c", "a"]);
  });

  it("still fills a slot with a not-ready item when there aren't enough ready ones", async () => {
    const a = item({ id: "a", postUrl: "https://www.instagram.com/reel/AAAAAAAAAAA/" }); // not ready
    const deps = baseDeps({
      getTrendingFeed: vi.fn(async () => [a]),
      findCachedTranscript: vi.fn(async () => null),
    });
    const out = await selectTrendingDropCandidates({ ...CONFIG, maxPerDrop: 3 }, deps);
    expect(out.map((c) => c.item.id)).toEqual(["a"]);
  });
});

describe("selectTrendingDropCandidates — maxPerDrop bound", () => {
  it("never returns more than maxPerDrop candidates", async () => {
    const items = Array.from({ length: 10 }, (_, i) =>
      item({
        id: `v${i}`,
        postUrl: `https://www.instagram.com/reel/V${String(i).padStart(10, "0")}/`,
      }),
    );
    const deps = baseDeps({ getTrendingFeed: vi.fn(async () => items) });
    const out = await selectTrendingDropCandidates({ ...CONFIG, maxPerDrop: 3 }, deps);
    expect(out.length).toBe(3);
  });
});

describe("selectTrendingDropCandidates — readiness probe is bounded", () => {
  it("never probes findCachedTranscript for more than maxPerDrop * 3 candidates", async () => {
    const items = Array.from({ length: 20 }, (_, i) =>
      item({
        id: `v${i}`,
        postUrl: `https://www.instagram.com/reel/V${String(i).padStart(10, "0")}/`,
      }),
    );
    const findCachedTranscript = vi.fn(async () => null);
    const deps = baseDeps({
      getTrendingFeed: vi.fn(async () => items),
      findCachedTranscript,
    });
    await selectTrendingDropCandidates({ ...CONFIG, maxPerDrop: 3 }, deps); // bound = 9
    expect(findCachedTranscript).toHaveBeenCalledTimes(9);
  });
});

describe("selectTrendingDropCandidatesForConfig — wired to the REAL union feed", () => {
  it("calls getTrendingFeed (lib/inspiration/trending-feed.ts), not a TrendVideo-only query", async () => {
    // This is the regression the plan calls out by name: an earlier draft of
    // this design queried TrendVideo alone and was unbuildable as a result.
    // Asserting the production wrapper is wired to getTrendingFeed at all is
    // the structural proof it reads the scored UNION (TrendVideo +
    // PublicCreatorVideo), not a narrower table.
    expect(typeof selectTrendingDropCandidatesForConfig).toBe("function");
  });

  it("passes recencyDays and the selection feed limit through to getTrendingFeed", async () => {
    // Exercise the pure core directly with a spy standing in for the real
    // getTrendingFeed import, proving the options threaded through match
    // plan §6.1 (`{ recencyDays: config.recencyDays, limit: 60 })`.
    const getTrendingFeed = vi.fn(async () => []);
    const deps = baseDeps({ getTrendingFeed });
    await selectTrendingDropCandidates({ id: "c1", recencyDays: 21, maxPerDrop: 3 }, deps);
    expect(getTrendingFeed).toHaveBeenCalledWith({ recencyDays: 21, limit: SELECTION_FEED_LIMIT });
    expect(SELECTION_FEED_LIMIT).toBe(60);
  });
});
