/**
 * Regression: the free IG web-API mappers used to read only the legacy
 * `video_view_count` field, leaving modern Reels at viewCount=0 because IG
 * exposes plays as `video_play_count` / `play_count` on the GraphQL
 * timeline node. These tests pin the field-priority order so a future
 * refactor cannot silently regress the Inspiration page back to zeros.
 *
 * Both stage-1 (web_profile_info) and stage-2 (graphql/query pagination)
 * mappers are covered.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: mockAxiosGet,
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/scrape/proxy", () => ({ getProxyConfig: () => ({}) }));

beforeEach(() => {
  mockAxiosGet.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Build a single timeline-media edge — these are the IG `edge_owner_to_
 * timeline_media.edges[n].node` shapes both web_profile_info (stage 1) and
 * graphql/query (stage 2) return.
 */
function makeEdge(node: Record<string, unknown>) {
  return { node: { is_video: true, ...node } };
}

function makeWebProfileInfoResponse(
  edges: Array<ReturnType<typeof makeEdge>>,
  options: { hasNextPage?: boolean; endCursor?: string | null } = {},
) {
  return {
    data: {
      data: {
        user: {
          id: "1234",
          edge_owner_to_timeline_media: {
            edges,
            page_info: {
              has_next_page: options.hasNextPage ?? false,
              end_cursor: options.endCursor ?? null,
            },
          },
        },
      },
    },
  };
}

/**
 * Build a `/graphql/query/` response — same shape as stage-1 except the
 * top-level `user` is nested under `data.user`. Stage 2 is what
 * `fetchUserFeedViaGraphql` consumes when stage 1's page_info says
 * `has_next_page: true`.
 */
function makeGraphqlPaginationResponse(
  edges: Array<ReturnType<typeof makeEdge>>,
) {
  return {
    data: {
      data: {
        user: {
          edge_owner_to_timeline_media: {
            edges,
            page_info: { has_next_page: false, end_cursor: null },
          },
        },
      },
    },
  };
}

describe("scrapeInstagramViaWebApi — stage-1 viewCount field priority", () => {
  it("prefers video_play_count when present (modern Reel)", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeWebProfileInfoResponse([
        makeEdge({
          id: "reel1",
          shortcode: "ABC123",
          video_play_count: 50_000,
          video_view_count: null,
          edge_liked_by: { count: 1200 },
          edge_media_to_comment: { count: 40 },
          taken_at_timestamp: 1_700_000_000,
        }),
      ]),
    );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    expect(videos).toHaveLength(1);
    expect(videos[0].viewCount).toBe(50_000);
    expect(videos[0].likeCount).toBe(1200);
    expect(videos[0].commentCount).toBe(40);
  });

  it("falls back to play_count when video_play_count is missing", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeWebProfileInfoResponse([
        makeEdge({
          id: "reel2",
          shortcode: "DEF456",
          // No video_play_count — modern variant payloads sometimes only ship `play_count`.
          play_count: 12_345,
          edge_liked_by: { count: 100 },
          edge_media_to_comment: { count: 5 },
          taken_at_timestamp: 1_700_000_000,
        }),
      ]),
    );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    expect(videos[0].viewCount).toBe(12_345);
  });

  it("falls back to the legacy video_view_count when neither play field is set", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeWebProfileInfoResponse([
        makeEdge({
          id: "reel3",
          shortcode: "GHI789",
          video_view_count: 999,
          edge_liked_by: { count: 10 },
          edge_media_to_comment: { count: 1 },
          taken_at_timestamp: 1_700_000_000,
        }),
      ]),
    );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    expect(videos[0].viewCount).toBe(999);
  });

  it("returns 0 when every count field is null/missing — does not produce NaN", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeWebProfileInfoResponse([
        makeEdge({
          id: "reel4",
          shortcode: "JKL000",
          video_play_count: null,
          play_count: null,
          video_view_count: null,
          edge_liked_by: { count: 0 },
          edge_media_to_comment: { count: 0 },
          taken_at_timestamp: 1_700_000_000,
        }),
      ]),
    );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    expect(videos[0].viewCount).toBe(0);
    expect(Number.isFinite(videos[0].viewCount)).toBe(true);
  });

  it("collapses NaN-producing values (e.g., \"N/A\") to 0 instead of persisting NaN", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeWebProfileInfoResponse([
        makeEdge({
          id: "reel5",
          shortcode: "MNO111",
          video_play_count: "N/A",
          play_count: "N/A",
          edge_liked_by: { count: 0 },
          edge_media_to_comment: { count: 0 },
          taken_at_timestamp: 1_700_000_000,
        }),
      ]),
    );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    expect(videos[0].viewCount).toBe(0);
    expect(Number.isNaN(videos[0].viewCount)).toBe(false);
  });

  it("accepts numeric-string counts (Number-coerced) — IG sometimes returns play_count as a string", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      makeWebProfileInfoResponse([
        makeEdge({
          id: "reel6",
          shortcode: "PQR222",
          play_count: "9876",
          edge_liked_by: { count: 0 },
          edge_media_to_comment: { count: 0 },
          taken_at_timestamp: 1_700_000_000,
        }),
      ]),
    );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    expect(videos[0].viewCount).toBe(9876);
  });

  it("falls through a poisoned 'N/A' on the highest-priority field to a valid lower-priority count (codex P1)", async () => {
    // Regression: a bare `?? ?? ??` chain stops at "N/A" because nullish-
    // coalescing only short-circuits on null/undefined. The mapper must use
    // a first-finite walker (`firstFiniteCount`) so a poisoned upstream
    // field does not silently zero out a row that has a valid
    // lower-priority count.
    mockAxiosGet.mockResolvedValueOnce(
      makeWebProfileInfoResponse([
        makeEdge({
          id: "reel_na",
          shortcode: "NA0001",
          video_play_count: "N/A",
          play_count: 42_000,
          edge_liked_by: { count: 100 },
          edge_media_to_comment: { count: 0 },
          taken_at_timestamp: 1_700_000_000,
        }),
      ]),
    );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    expect(videos[0].viewCount).toBe(42_000);
  });

  it("ignores empty / whitespace-only strings on the highest-priority field (codex P1 round 2)", async () => {
    // Regression: `Number("")` === 0 and `Number("   ")` === 0, so a bare
    // empty-string highest-priority field would be SELECTED by a naive
    // walker and persist as a real zero — masking a valid lower-priority
    // count. `firstFiniteCount` must skip blank/whitespace strings the
    // same way it skips null/undefined.
    mockAxiosGet.mockResolvedValueOnce(
      makeWebProfileInfoResponse([
        makeEdge({
          id: "reel_blank",
          shortcode: "BLNK01",
          video_play_count: "",
          play_count: 12_000,
          edge_liked_by: { count: 0 },
          edge_media_to_comment: { count: 0 },
          taken_at_timestamp: 1_700_000_000,
        }),
        makeEdge({
          id: "reel_blank2",
          shortcode: "BLNK02",
          video_play_count: "   ",
          play_count: 7_500,
          edge_liked_by: { count: 0 },
          edge_media_to_comment: { count: 0 },
          taken_at_timestamp: 1_700_000_000,
        }),
      ]),
    );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    expect(videos[0].viewCount).toBe(12_000);
    expect(videos[1].viewCount).toBe(7_500);
  });
});

describe("scrapeInstagramViaWebApi — stage-2 GraphQL pagination viewCount", () => {
  it("applies the same Reel-play field priority on stage-2 GraphQL pagination", async () => {
    // Stage 1 returns one post + has_next_page=true so the scraper drives
    // into fetchUserFeedViaGraphql; stage 2 returns a separate post with
    // video_play_count populated. Pin that the stage-2 mapper picks the
    // same field-order as stage 1.
    mockAxiosGet
      // Stage 1: web_profile_info
      .mockResolvedValueOnce(
        makeWebProfileInfoResponse(
          [
            makeEdge({
              id: "reel_stage1",
              shortcode: "S1A",
              play_count: 100,
              edge_liked_by: { count: 5 },
              edge_media_to_comment: { count: 1 },
              taken_at_timestamp: 1_700_000_000,
            }),
          ],
          { hasNextPage: true, endCursor: "cursor-stage1" },
        ),
      )
      // Stage 2: graphql/query
      .mockResolvedValueOnce(
        makeGraphqlPaginationResponse([
          makeEdge({
            id: "reel_stage2",
            shortcode: "S2A",
            video_play_count: 200_000,
            edge_liked_by: { count: 800 },
            edge_media_to_comment: { count: 30 },
            taken_at_timestamp: 1_700_000_000,
          }),
        ]),
      );

    const { scrapeInstagramViaWebApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const videos = await scrapeInstagramViaWebApi("someone");

    // Stage 1 + stage 2 deduped by platformVideoId
    expect(videos).toHaveLength(2);
    const stage2 = videos.find((v) => v.platformVideoId === "reel_stage2");
    expect(stage2?.viewCount).toBe(200_000);
    expect(stage2?.likeCount).toBe(800);
    expect(stage2?.commentCount).toBe(30);
  });
});
