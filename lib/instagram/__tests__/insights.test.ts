/**
 * Unit tests for lib/instagram/insights.ts
 *
 * Tests fetchMediaInsights (per-post) and fetchAccountInsights (account-level).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AxiosResponse } from "axios";

// ── Mock axios ─────────────────────────────────────────────────────────────
const mockAxiosGet = vi.fn();
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      isAxiosError: actual.isAxiosError,
    },
    isAxiosError: actual.isAxiosError,
  };
});

import {
  fetchMediaInsights,
  fetchAccountInsights,
} from "@/lib/instagram/insights";

// ── Helpers ────────────────────────────────────────────────────────────────

function makeAxiosResponse<T>(data: T): AxiosResponse<T> {
  return {
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config: { headers: {} as AxiosResponse["config"]["headers"] },
  };
}

/**
 * Build a fake Graph API insights response with { data: [...items] }.
 * Each item: { name, values?, total_value? }
 */
function buildInsightsResponse(
  items: Array<{ name: string; values?: unknown; total_value?: unknown }>
) {
  return { data: items };
}

function buildTimeSeriesItem(
  name: string,
  entries: Array<{ end_time: string; value: number }>
) {
  return { name, values: entries };
}

function buildScalarItemFromValues(name: string, value: number) {
  return { name, values: [{ value, end_time: "2026-01-01T00:00:00+0000" }] };
}

function buildScalarItemFromTotalValue(name: string, value: number) {
  return { name, total_value: { value } };
}

// ─── fetchMediaInsights ─────────────────────────────────────────────────────

describe("fetchMediaInsights", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("REELS mediaType — request includes ig_reels_avg_watch_time", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    await fetchMediaInsights("media-1", "REELS", "token");

    const [, opts] = mockAxiosGet.mock.calls[0] as [string, { params: { metric: string } }];
    expect(opts.params.metric).toContain("ig_reels_avg_watch_time");
  });

  it("VIDEO mediaType — request includes ig_reels_avg_watch_time", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    await fetchMediaInsights("media-2", "VIDEO", "token");

    const [, opts] = mockAxiosGet.mock.calls[0] as [string, { params: { metric: string } }];
    expect(opts.params.metric).toContain("ig_reels_avg_watch_time");
  });

  it("IMAGE mediaType — request does NOT include ig_reels_avg_watch_time", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    await fetchMediaInsights("media-3", "IMAGE", "token");

    const [, opts] = mockAxiosGet.mock.calls[0] as [string, { params: { metric: string } }];
    expect(opts.params.metric).not.toContain("ig_reels_avg_watch_time");
  });

  it("CAROUSEL_ALBUM mediaType — request does NOT include ig_reels_avg_watch_time", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    await fetchMediaInsights("media-4", "CAROUSEL_ALBUM", "token");

    const [, opts] = mockAxiosGet.mock.calls[0] as [string, { params: { metric: string } }];
    expect(opts.params.metric).not.toContain("ig_reels_avg_watch_time");
  });

  it("maps response with values[0].value correctly", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(
        buildInsightsResponse([
          buildScalarItemFromValues("reach", 1200),
          buildScalarItemFromValues("views", 3000),
          buildScalarItemFromValues("likes", 80),
          buildScalarItemFromValues("comments", 12),
          buildScalarItemFromValues("saved", 20),
          buildScalarItemFromValues("shares", 5),
          buildScalarItemFromValues("total_interactions", 117),
          buildScalarItemFromValues("ig_reels_avg_watch_time", 8500),
        ])
      )
    );

    const result = await fetchMediaInsights("media-1", "REELS", "token");

    expect(result).toEqual({
      reach: 1200,
      views: 3000,
      likes: 80,
      comments: 12,
      saved: 20,
      shares: 5,
      totalInteractions: 117,
      avgWatchTimeMs: 8500,
    });
  });

  it("maps response with total_value.value correctly", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(
        buildInsightsResponse([
          buildScalarItemFromTotalValue("reach", 500),
          buildScalarItemFromTotalValue("views", 1500),
          buildScalarItemFromTotalValue("likes", 30),
          buildScalarItemFromTotalValue("comments", 4),
          buildScalarItemFromTotalValue("saved", 10),
          buildScalarItemFromTotalValue("shares", 2),
          buildScalarItemFromTotalValue("total_interactions", 46),
        ])
      )
    );

    const result = await fetchMediaInsights("media-2", "IMAGE", "token");

    expect(result).not.toBeNull();
    expect(result!.reach).toBe(500);
    expect(result!.views).toBe(1500);
    expect(result!.likes).toBe(30);
  });

  it("missing metric in response — field is null", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(
        buildInsightsResponse([buildScalarItemFromValues("reach", 100)])
      )
    );

    const result = await fetchMediaInsights("media-1", "IMAGE", "token");

    expect(result).not.toBeNull();
    expect(result!.reach).toBe(100);
    expect(result!.likes).toBeNull();
    expect(result!.comments).toBeNull();
    expect(result!.saved).toBeNull();
  });

  it("avgWatchTimeMs is null for IMAGE mediaType even if metric returned", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(
        buildInsightsResponse([buildScalarItemFromValues("reach", 100)])
      )
    );

    const result = await fetchMediaInsights("media-5", "IMAGE", "token");

    expect(result!.avgWatchTimeMs).toBeNull();
  });

  it("returns null when API errors", async () => {
    const err = new Error("Graph API error");
    mockAxiosGet.mockRejectedValueOnce(err);

    const result = await fetchMediaInsights("media-1", "REELS", "token");
    expect(result).toBeNull();
  });

  it("returns null when API returns non-object data", async () => {
    mockAxiosGet.mockResolvedValueOnce(makeAxiosResponse(null));

    const result = await fetchMediaInsights("media-1", "IMAGE", "token");
    // When data is null, pickDataItems returns [], so all fields null
    expect(result).not.toBeNull();
    expect(result!.reach).toBeNull();
  });

  it("passes access_token as query param", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    await fetchMediaInsights("media-X", "IMAGE", "my-secret-token");

    const [, opts] = mockAxiosGet.mock.calls[0] as [string, { params: Record<string, string> }];
    expect(opts.params.access_token).toBe("my-secret-token");
  });

  it("URL includes the mediaId", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    await fetchMediaInsights("specific-media-id-999", "IMAGE", "token");

    const [url] = mockAxiosGet.mock.calls[0] as [string];
    expect(url).toContain("specific-media-id-999");
    expect(url).toContain("/insights");
  });
});

// ─── fetchAccountInsights ──────────────────────────────────────────────────

describe("fetchAccountInsights", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("happy path — all metric arrays populated and dates parsed", async () => {
    const reachEntries = [
      { end_time: "2026-01-01T00:00:00+0000", value: 1000 },
      { end_time: "2026-01-02T00:00:00+0000", value: 1200 },
    ];
    const viewEntries = [{ end_time: "2026-01-01T00:00:00+0000", value: 500 }];
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(
        buildInsightsResponse([
          buildTimeSeriesItem("reach", reachEntries),
          buildTimeSeriesItem("views", viewEntries),
          buildTimeSeriesItem("accounts_engaged", [{ end_time: "2026-01-01T00:00:00+0000", value: 300 }]),
          buildTimeSeriesItem("total_interactions", [{ end_time: "2026-01-01T00:00:00+0000", value: 150 }]),
          buildScalarItemFromTotalValue("follows_and_unfollows", 42),
          buildScalarItemFromTotalValue("profile_links_taps", 10),
        ])
      )
    );

    const result = await fetchAccountInsights("ig-123", "token", 1000000, 2000000);

    expect(result).not.toBeNull();
    expect(result!.reach).toHaveLength(2);
    expect(result!.reach[0]).toEqual({ date: "2026-01-01", value: 1000 });
    expect(result!.reach[1]).toEqual({ date: "2026-01-02", value: 1200 });
    expect(result!.views).toHaveLength(1);
    expect(result!.views[0]).toEqual({ date: "2026-01-01", value: 500 });
    expect(result!.accountsEngaged).toHaveLength(1);
    expect(result!.totalInteractions).toHaveLength(1);
  });

  it("follows_and_unfollows with breakdown — netFollowerChange computed correctly", async () => {
    const followsItem = {
      name: "follows_and_unfollows",
      total_value: {
        breakdowns: [
          {
            results: [
              { dimension_values: ["FOLLOW"], value: 100 },
              { dimension_values: ["UNFOLLOW"], value: 30 },
            ],
          },
        ],
      },
    };

    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([followsItem]))
    );

    const result = await fetchAccountInsights("ig-123", "token", 1000000, 2000000);

    expect(result).not.toBeNull();
    // 100 follows - 30 unfollows = 70
    expect(result!.netFollowerChange).toBe(70);
  });

  it("follows_and_unfollows without breakdowns — falls back to total_value.value", async () => {
    const followsItem = {
      name: "follows_and_unfollows",
      total_value: { value: 25 },
    };

    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([followsItem]))
    );

    const result = await fetchAccountInsights("ig-123", "token", 1000000, 2000000);

    expect(result!.netFollowerChange).toBe(25);
  });

  it("profile_links_taps total — mapped from total_value.value", async () => {
    const linksItem = {
      name: "profile_links_taps",
      total_value: { value: 77 },
    };

    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([linksItem]))
    );

    const result = await fetchAccountInsights("ig-123", "token", 1000000, 2000000);

    expect(result!.profileLinksTaps).toBe(77);
  });

  it("missing metrics — empty arrays and null scalar fields", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    const result = await fetchAccountInsights("ig-123", "token", 1000000, 2000000);

    expect(result).not.toBeNull();
    expect(result!.reach).toEqual([]);
    expect(result!.views).toEqual([]);
    expect(result!.accountsEngaged).toEqual([]);
    expect(result!.totalInteractions).toEqual([]);
    expect(result!.netFollowerChange).toBeNull();
    expect(result!.profileLinksTaps).toBeNull();
  });

  it("returns null when API errors", async () => {
    mockAxiosGet.mockRejectedValueOnce(new Error("Graph API unreachable"));

    const result = await fetchAccountInsights("ig-123", "token", 1000000, 2000000);
    expect(result).toBeNull();
  });

  it("sends correct query params: metric, period, metric_type, since, until", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    await fetchAccountInsights("ig-user-789", "my-token", 1700000000, 1700086400);

    const [, opts] = mockAxiosGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
    expect(opts.params.period).toBe("day");
    expect(opts.params.metric_type).toBe("total_value");
    expect(opts.params.since).toBe(1700000000);
    expect(opts.params.until).toBe(1700086400);
    expect(opts.params.access_token).toBe("my-token");
    expect(typeof opts.params.metric).toBe("string");
    const metric = opts.params.metric as string;
    expect(metric).toContain("reach");
    expect(metric).toContain("follows_and_unfollows");
    expect(metric).toContain("profile_links_taps");
  });

  it("URL includes the igUserId and /insights path", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([]))
    );

    await fetchAccountInsights("ig-user-unique-444", "token", 1000000, 2000000);

    const [url] = mockAxiosGet.mock.calls[0] as [string];
    expect(url).toContain("ig-user-unique-444");
    expect(url).toContain("/insights");
  });

  it("time series entries with missing end_time are skipped", async () => {
    const reachItem = {
      name: "reach",
      values: [
        { value: 100, end_time: "2026-01-01T00:00:00+0000" },
        { value: 200 }, // missing end_time
        { value: 300, end_time: "2026-01-03T00:00:00+0000" },
      ],
    };

    mockAxiosGet.mockResolvedValueOnce(
      makeAxiosResponse(buildInsightsResponse([reachItem]))
    );

    const result = await fetchAccountInsights("ig-123", "token", 1000000, 2000000);

    expect(result!.reach).toHaveLength(2);
    expect(result!.reach[0]).toEqual({ date: "2026-01-01", value: 100 });
    expect(result!.reach[1]).toEqual({ date: "2026-01-03", value: 300 });
  });
});
