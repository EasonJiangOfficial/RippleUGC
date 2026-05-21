/**
 * Tests for lib/posting/youtube-insights.ts — fetchYouTubeInsights.
 *
 * Tests:
 *   1. Happy path: returns { viewCount, likeCount, commentCount } as numbers.
 *   2. Missing fields default to 0.
 *   3. Non-numeric strings default to 0.
 *   4. Returns null when items array is empty.
 *   5. Returns null when statistics field is missing.
 *   6. Returns null on axios error.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      get: vi.fn(),
    },
  };
});

import axios from "axios";
import { fetchYouTubeInsights } from "@/lib/posting/youtube-insights";

const mockGet = vi.mocked(axios.get);

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── fetchYouTubeInsights ─────────────────────────────────────────────────────

describe("fetchYouTubeInsights()", () => {
  it("returns viewCount, likeCount, commentCount as numbers on success", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [
          {
            id: "vid-001",
            statistics: {
              viewCount: "12345",
              likeCount: "678",
              commentCount: "90",
            },
          },
        ],
      },
    });

    const result = await fetchYouTubeInsights("vid-001", "access-token");
    expect(result).toEqual({ viewCount: 12345, likeCount: 678, commentCount: 90 });
  });

  it("passes the video id and Authorization header in the request", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [
          { id: "vid-aaa", statistics: { viewCount: "1", likeCount: "2", commentCount: "3" } },
        ],
      },
    });

    await fetchYouTubeInsights("vid-aaa", "bearer-tok-xyz");
    const [url, config] = mockGet.mock.calls[0];
    expect(url).toBe("https://www.googleapis.com/youtube/v3/videos");
    expect(config?.params?.id).toBe("vid-aaa");
    expect(config?.headers?.Authorization).toBe("Bearer bearer-tok-xyz");
  });

  it("viewCount defaults to 0 when field is missing", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [
          { id: "vid-002", statistics: { likeCount: "5", commentCount: "2" } },
        ],
      },
    });

    const result = await fetchYouTubeInsights("vid-002", "tok");
    expect(result?.viewCount).toBe(0);
  });

  it("likeCount defaults to 0 when field is missing", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [
          { id: "vid-003", statistics: { viewCount: "100", commentCount: "2" } },
        ],
      },
    });

    const result = await fetchYouTubeInsights("vid-003", "tok");
    expect(result?.likeCount).toBe(0);
  });

  it("commentCount defaults to 0 when field is missing", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [
          { id: "vid-004", statistics: { viewCount: "100", likeCount: "10" } },
        ],
      },
    });

    const result = await fetchYouTubeInsights("vid-004", "tok");
    expect(result?.commentCount).toBe(0);
  });

  it("all counts default to 0 when statistics fields are all missing", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [{ id: "vid-005", statistics: {} }],
      },
    });

    const result = await fetchYouTubeInsights("vid-005", "tok");
    expect(result).toEqual({ viewCount: 0, likeCount: 0, commentCount: 0 });
  });

  it("returns null when items array is empty", async () => {
    mockGet.mockResolvedValueOnce({
      data: { items: [] },
    });

    const result = await fetchYouTubeInsights("vid-006", "tok");
    expect(result).toBeNull();
  });

  it("returns null when statistics field is missing from item", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [{ id: "vid-007" }],
      },
    });

    const result = await fetchYouTubeInsights("vid-007", "tok");
    expect(result).toBeNull();
  });

  it("returns null when items is undefined in response", async () => {
    mockGet.mockResolvedValueOnce({
      data: {},
    });

    const result = await fetchYouTubeInsights("vid-008", "tok");
    expect(result).toBeNull();
  });

  it("returns null on axios error (catches and returns null)", async () => {
    mockGet.mockRejectedValueOnce(new Error("Network error"));

    const result = await fetchYouTubeInsights("vid-009", "tok");
    expect(result).toBeNull();
  });

  it("non-numeric string stat value defaults to 0", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [
          {
            id: "vid-010",
            statistics: {
              viewCount: "NaN",
              likeCount: "abc",
              commentCount: "??",
            },
          },
        ],
      },
    });

    const result = await fetchYouTubeInsights("vid-010", "tok");
    expect(result).toEqual({ viewCount: 0, likeCount: 0, commentCount: 0 });
  });

  it("parses large numeric strings correctly", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        items: [
          {
            id: "vid-011",
            statistics: {
              viewCount: "9999999",
              likeCount: "500000",
              commentCount: "12345",
            },
          },
        ],
      },
    });

    const result = await fetchYouTubeInsights("vid-011", "tok");
    expect(result?.viewCount).toBe(9999999);
    expect(result?.likeCount).toBe(500000);
    expect(result?.commentCount).toBe(12345);
  });
});
