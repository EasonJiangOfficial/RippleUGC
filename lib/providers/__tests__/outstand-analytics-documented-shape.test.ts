/**
 * `mapOutstandAnalytics` against the response shape Outstand actually
 * DOCUMENTS for `GET /posts/{id}/analytics`
 * (www.outstand.so/docs/get-post-analytics, read 2026-08-23).
 *
 * The parser was written before that schema was read, from the ACCOUNT-level
 * route's body, and looked for `data.engagement.views` / a flat `views`. The
 * documented per-post body has neither — it fans out per account under
 * `metrics_by_account[]` — so it parsed to all-`undefined` and the ingest wrote
 * nothing at all. Fail-closed, so no fabricated number ever landed; but it also
 * delivered none, and for FACEBOOK that is the metric going dark: #1381 deleted
 * the Apify job and there is no `lib/sync/facebook-sync.ts` fallback the way
 * Instagram, TikTok and YouTube each have one.
 *
 * These are unit tests over the pure mapper — no key, no network. What they
 * prove is that the DOCUMENTED shape now maps; they cannot prove a live
 * response matches its own docs.
 */
import { describe, it, expect } from "vitest";
import { mapOutstandAnalytics } from "../outstand";
import { buildMetricsUpdate, hasWritableMetrics } from "@/lib/metrics/metrics-update";

/** The docs' example body, trimmed to the fields the mapper reads. */
function documentedBody(
  rows: Array<{
    platform_post_id: string;
    network: string;
    metrics?: Record<string, unknown>;
    metrics_error?: unknown;
  }>,
) {
  return {
    success: true,
    post: { id: "9dyJS", publishedAt: "2026-08-01T14:15:22Z" },
    metrics_by_account: rows.map((r) => ({
      social_account: { id: "sa_1", nickname: "n", network: r.network, username: "u" },
      platform_post_id: r.platform_post_id,
      platform_post_url: "https://example.test/p/1",
      published_at: "2026-08-01T14:15:22Z",
      ...(r.metrics ? { metrics: r.metrics } : {}),
      ...(r.metrics_error !== undefined ? { metrics_error: r.metrics_error } : {}),
    })),
    aggregated_metrics: { total_views: 999999, total_likes: 999999 },
  };
}

describe("mapOutstandAnalytics — documented metrics_by_account shape", () => {
  it("FACEBOOK: reads views/likes/comments/shares off the matching account row", () => {
    const body = documentedBody([
      {
        platform_post_id: "fb_123",
        network: "facebook",
        metrics: {
          likes: 12,
          comments: 3,
          shares: 4,
          views: 5678,
          impressions: 9999,
          reach: 8888,
          engagement_rate: 0.1,
          platform_specific: { property1: null },
        },
      },
    ]);

    expect(mapOutstandAnalytics(body, "fb_123")).toEqual({
      candidateIds: [],
      viewCount: 5678,
      likeCount: 12,
      commentCount: 3,
      shareCount: 4,
    });
  });

  it("the mapped payload survives the write guard and would really be written", () => {
    const body = documentedBody([
      { platform_post_id: "fb_123", network: "facebook", metrics: { views: 5678 } },
    ]);
    const update = buildMetricsUpdate(mapOutstandAnalytics(body, "fb_123"));
    expect(hasWritableMetrics(update)).toBe(true);
    expect(update.viewCount).toBe(5678);
    expect(update.viewsSyncedAt).toBeInstanceOf(Date);
  });

  it("multi-account post: picks THIS account's row, never another's", () => {
    const body = documentedBody([
      { platform_post_id: "ig_999", network: "instagram", metrics: { views: 111 } },
      { platform_post_id: "fb_123", network: "facebook", metrics: { views: 222 } },
    ]);
    expect(mapOutstandAnalytics(body, "fb_123").viewCount).toBe(222);
    expect(mapOutstandAnalytics(body, "ig_999").viewCount).toBe(111);
  });

  it("an id that matches no row writes NOTHING (never falls back to another account)", () => {
    const body = documentedBody([
      { platform_post_id: "ig_999", network: "instagram", metrics: { views: 111 } },
      { platform_post_id: "fb_123", network: "facebook", metrics: { views: 222 } },
    ]);
    const m = mapOutstandAnalytics(body, "fb_nope");
    expect(m.viewCount).toBeUndefined();
    expect(hasWritableMetrics(buildMetricsUpdate(m))).toBe(false);
  });

  it("no caller id + several rows is AMBIGUOUS → nothing", () => {
    const body = documentedBody([
      { platform_post_id: "ig_999", network: "instagram", metrics: { views: 111 } },
      { platform_post_id: "fb_123", network: "facebook", metrics: { views: 222 } },
    ]);
    expect(mapOutstandAnalytics(body).viewCount).toBeUndefined();
  });

  it("no caller id + exactly one row → that row", () => {
    const body = documentedBody([
      { platform_post_id: "fb_123", network: "facebook", metrics: { views: 222 } },
    ]);
    expect(mapOutstandAnalytics(body).viewCount).toBe(222);
  });

  it("a row carrying metrics_error is refused WHOLE", () => {
    const body = documentedBody([
      {
        platform_post_id: "fb_123",
        network: "facebook",
        metrics: { views: 5678, likes: 12 },
        metrics_error: { code: "token_expired", message: "reconnect" },
      },
    ]);
    const m = mapOutstandAnalytics(body, "fb_123");
    expect(m.viewCount).toBeUndefined();
    expect(m.likeCount).toBeUndefined();
  });

  it("aggregated_metrics is NEVER used as a fallback (it sums other accounts)", () => {
    const body = documentedBody([
      { platform_post_id: "fb_123", network: "facebook" }, // no `metrics` key
    ]);
    expect(mapOutstandAnalytics(body, "fb_123").viewCount).toBeUndefined();
  });

  it("impressions/reach are still refused — they are not PLAYS", () => {
    const body = documentedBody([
      {
        platform_post_id: "fb_123",
        network: "facebook",
        metrics: { impressions: 9999, reach: 8888 },
      },
    ]);
    expect(mapOutstandAnalytics(body, "fb_123").viewCount).toBeUndefined();
  });

  it("a zero view count stays unwritable (a fabricated 0 prices a video at $0)", () => {
    const body = documentedBody([
      { platform_post_id: "fb_123", network: "facebook", metrics: { views: 0, likes: 0 } },
    ]);
    const update = buildMetricsUpdate(mapOutstandAnalytics(body, "fb_123"));
    expect(hasWritableMetrics(update)).toBe(false);
    expect(update.viewsSyncedAt).toBeUndefined();
  });

  it("the previously-observed account-level shapes still parse (fallback kept)", () => {
    expect(
      mapOutstandAnalytics({ data: { engagement: { views: 331965, likes: 7 } } }, "fb_123")
        .viewCount,
    ).toBe(331965);
    expect(mapOutstandAnalytics({ views: 42 }, "fb_123").viewCount).toBe(42);
  });
});
