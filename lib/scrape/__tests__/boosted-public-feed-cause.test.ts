/**
 * Transient scraper failures carry a short `cause` token (never a URL, header or
 * body), and a YouTube caption is the title first, the description second.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  igGate: vi.fn(),
  ytGate: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({ get: mocks.get, set: mocks.set }),
}));
vi.mock("../looter2", () => ({
  LOOTER2_HOST: "instagram-looter2.p.rapidapi.com",
  looter2RequestHeaders: mocks.igGate,
}));
vi.mock("../tiktok-api23-budget", () => ({ ensureTikTokApi23Budget: vi.fn() }));
vi.mock("../youtube-data-budget", () => ({
  ensureYouTubeUnitBudget: mocks.ytGate,
  burnRemainingYouTubeBudget: vi.fn(),
}));
vi.mock("@/lib/capacity/instrument", () => ({
  captureRapidApiHeaders: vi.fn(),
  meterRapidApiRequest: vi.fn(),
  meterYouTubeApiUnits: vi.fn(),
}));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn() }));
import { BoostedFeedScraperError, createBoostedFeedScraper } from "../boosted-public-feed";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(null);
  mocks.set.mockResolvedValue("OK");
  mocks.igGate.mockResolvedValue({ "x-rapidapi-key": "synthetic" });
  process.env.RAPIDAPI_KEY = "synthetic";
  process.env.GOOGLE_API_KEY = "synthetic";
});

const fail = async (fetcher: typeof fetch) => {
  const error = await createBoostedFeedScraper("INSTAGRAM", { fetch: fetcher })
    .posts("1", null)
    .catch((e) => e);
  expect(error).toBeInstanceOf(BoostedFeedScraperError);
  return error as BoostedFeedScraperError;
};

describe("transient failures record a cause", () => {
  it("a 503 is http-503", async () => {
    const error = await fail(vi.fn().mockResolvedValue(new Response("busy", { status: 503 })));
    expect(error).toMatchObject({ kind: "transient", cause: "http-503" });
  });

  it("a 401 stays config and carries its status", async () => {
    const error = await fail(vi.fn().mockResolvedValue(new Response("no", { status: 401 })));
    expect(error).toMatchObject({ kind: "config", cause: "http-401" });
  });

  it("a network failure is `network`, and its message (which may hold a URL) is not carried", async () => {
    const error = await fail(vi.fn().mockRejectedValue(new TypeError("fetch failed https://x?key=SECRET")));
    expect(error).toMatchObject({ kind: "transient", cause: "network" });
    expect(JSON.stringify([error.message, error.cause])).not.toContain("SECRET");
  });

  it("a timeout is `timeout`", async () => {
    const timeout = Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
    const error = await fail(vi.fn().mockRejectedValue(timeout));
    expect(error).toMatchObject({ kind: "transient", cause: "timeout" });
  });

  it("a 200 that is not JSON is `json`", async () => {
    const error = await fail(vi.fn().mockResolvedValue(new Response("<html>oops</html>", { status: 200 })));
    expect(error).toMatchObject({ kind: "transient", cause: "json" });
  });

  it("a parseable but malformed 200 is still a payload error", async () => {
    const error = await fail(vi.fn().mockResolvedValue(new Response("[1,2]", { status: 200 })));
    expect(error.kind).toBe("payload");
  });
});

describe("YouTube caption is the title first", () => {
  const listing = { items: [{ contentDetails: { videoId: "v1", videoPublishedAt: "2026-11-01T00:00:00Z" } }] };
  const video = (snippet: Record<string, unknown>) => ({
    items: [
      {
        id: "v1",
        snippet: { channelId: "UC1", publishedAt: "2026-11-01T00:00:00Z", ...snippet },
        statistics: { viewCount: "9" },
      },
    ],
  });
  const caption = async (snippet: Record<string, unknown>) => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(listing)))
      .mockResolvedValueOnce(new Response(JSON.stringify(video(snippet))));
    const page = await createBoostedFeedScraper("YOUTUBE", { fetch: fetcher }).posts(
      JSON.stringify({ actor: "UC1", playlist: "UU1" }),
      null,
    );
    return page.posts[0].caption;
  };

  it("an empty description no longer wins over the title", async () => {
    expect(await caption({ title: "My short", description: "" })).toBe("My short");
  });
  it("a title beats a non-empty description", async () => {
    expect(await caption({ title: "My short", description: "long text" })).toBe("My short");
  });
  it("a blank title falls back to the description", async () => {
    expect(await caption({ title: "  ", description: "long text" })).toBe("long text");
  });
  it("neither is null", async () => {
    expect(await caption({ title: "", description: "" })).toBeNull();
  });
});
