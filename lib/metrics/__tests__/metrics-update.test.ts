/**
 * The no-overwrite WRITE GUARD — the money rail.
 *
 * PROVENANCE: these assertions are the guard-only cases rescued verbatim (in
 * substance) from lib/apify/__tests__/facebook-posts.test.ts ("no-overwrite
 * guard" block) and lib/apify/__tests__/social-posts.test.ts ("no-overwrite
 * write guard (the money rail)" block) when the Apify integration was deleted.
 * Those two files died with their subjects (the Apify actor mappers); the guard
 * did NOT die, so its coverage moved here rather than being dropped. The cases
 * that used to reach the guard THROUGH mapInstagramMetrics/mapTikTokMetrics/
 * mapApifyPostMetrics are re-expressed against buildMetricsUpdate directly with
 * the same literal values, so nothing about the guarantee is weakened.
 *
 * WHY THIS MATTERS: PlatformPost.viewCount is `Int @default(0)` with no null
 * state and lib/campaign-earnings.ts pays creators by summing it. A fabricated
 * 0 is indistinguishable from a real 0 and silently prices a video at $0. A
 * stale real number is recoverable; a fabricated zero is not.
 */
import { describe, it, expect } from "vitest";
import {
  buildMetricsUpdate,
  firstPositiveCount,
  hasWritableMetrics,
  toCount,
} from "../metrics-update";

describe("toCount — untrusted input coercion", () => {
  it("accepts a non-negative number and truncates a fraction", () => {
    expect(toCount(0)).toBe(0);
    expect(toCount(42)).toBe(42);
    expect(toCount(100.9)).toBe(100);
  });

  it("rejects null / NaN / Infinity / negative / non-numeric as UNKNOWN", () => {
    for (const bad of [null, undefined, Number.NaN, Infinity, -Infinity, -5, "123", {}, []]) {
      expect(toCount(bad)).toBeUndefined();
    }
  });
});

describe("firstPositiveCount — skips a zero primary, unlike ??", () => {
  it("returns the first POSITIVE source, falling through zero and garbage", () => {
    expect(firstPositiveCount(241820, 41365)).toBe(241820);
    // `??` would keep the 0 and drop the real 88.
    expect(firstPositiveCount(0, 88)).toBe(88);
    expect(firstPositiveCount(-5, 88)).toBe(88);
    expect(firstPositiveCount(Number.NaN, 88)).toBe(88);
    expect(firstPositiveCount(null, 88)).toBe(88);
  });

  it("returns undefined when no source is a usable positive count", () => {
    expect(firstPositiveCount()).toBeUndefined();
    expect(firstPositiveCount(0, null, Number.NaN, -1, "9")).toBeUndefined();
  });
});

describe("buildMetricsUpdate — no-overwrite guard", () => {
  it("zero views are NOT written (never clobber a real value with 0)", () => {
    const update = buildMetricsUpdate({ candidateIds: ["1"], viewCount: 0 });
    expect(update.viewCount).toBeUndefined();
    expect(update.viewsSyncedAt).toBeUndefined();
  });

  it("undefined views omit viewCount AND leave viewsSyncedAt unstamped", () => {
    const update = buildMetricsUpdate({ candidateIds: ["1"], likeCount: 5 });
    expect(update.viewCount).toBeUndefined();
    expect(update.viewsSyncedAt).toBeUndefined();
    expect(update.likeCount).toBe(5);
  });

  it("all-unknown metrics → empty update, hasWritableMetrics false", () => {
    const update = buildMetricsUpdate({ candidateIds: ["1"] });
    expect(update).toEqual({});
    expect(hasWritableMetrics(update)).toBe(false);
  });

  it("stamps viewsSyncedAt with the provided clock only when views are written", () => {
    const now = new Date("2020-01-02T03:04:05Z");
    const update = buildMetricsUpdate(
      { candidateIds: ["1"], viewCount: 10, likeCount: 2, commentCount: 3, shareCount: 4 },
      now,
    );
    expect(update).toEqual({
      viewCount: 10,
      likeCount: 2,
      commentCount: 3,
      shareCount: 4,
      viewsSyncedAt: now,
    });
  });

  it("writes only the fields it actually has, and stamps viewsSyncedAt with views", () => {
    // Was: buildMetricsUpdate(mapInstagramMetrics(IG_REEL), now) — same values.
    const now = new Date("2026-08-19T00:00:00.000Z");
    const update = buildMetricsUpdate(
      { candidateIds: ["DZN3mhZBQ_Q"], viewCount: 241820, likeCount: 11481, commentCount: 92 },
      now,
    );
    expect(update).toEqual({
      viewCount: 241820,
      likeCount: 11481,
      commentCount: 92,
      viewsSyncedAt: now,
    });
  });

  it("omits views entirely for a partial item, leaving the stored value alone", () => {
    // Was: an IG IMAGE post — likes/comments but no view field at all.
    const update = buildMetricsUpdate({
      candidateIds: ["DZxvMgyH8yR"],
      likeCount: 55952,
      commentCount: 110,
    });
    expect("viewCount" in update).toBe(false);
    expect("viewsSyncedAt" in update).toBe(false);
    expect(update.likeCount).toBe(55952);
  });

  it("NEVER emits a zero for any metric", () => {
    const update = buildMetricsUpdate({
      candidateIds: ["7"],
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
    });
    expect(update).toEqual({});
    expect(hasWritableMetrics(update)).toBe(false);
    expect(Object.values(update)).not.toContain(0);
  });

  it("a real view count alongside all-zero engagement writes ONLY the views", () => {
    const update = buildMetricsUpdate({
      candidateIds: ["1"],
      viewCount: 500,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
    });
    expect(update.viewCount).toBe(500);
    expect(update.likeCount).toBeUndefined();
    expect(update.commentCount).toBeUndefined();
    expect(update.shareCount).toBeUndefined();
  });

  it("a negative count is never written (untrusted input reaching the writer)", () => {
    const update = buildMetricsUpdate({ candidateIds: ["1"], viewCount: -5, likeCount: -1 });
    expect(update).toEqual({});
    expect(hasWritableMetrics(update)).toBe(false);
  });
});
