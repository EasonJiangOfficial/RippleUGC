/**
 * The tiktok-api23 CHALLENGE leg is dead, and is now only a fallback.
 *
 * Live-probed 2026-07-26 with the production key: `/api/challenge/info`
 * returns HTTP 204 with an empty body for every hashtag (incl. #fyp), and
 * `/api/challenge/posts` returns an empty 204 even for a known-good challenge
 * id — so the whole challenge family is provider-broken, not just the id
 * lookup #973/#984 documented. Discovery was therefore ingesting zero rows.
 *
 * `/api/search/video` on the same host is healthy and is now strategy 1. This
 * file pins BOTH halves of that arrangement:
 *   - the replacement path is the one actually taken — when search returns
 *     videos the challenge endpoints are never called and no alert fires;
 *   - the dead leg still degrades gracefully when it IS reached (search came
 *     up empty): [] is returned, and a WARN digest alert fires at most once
 *     per UTC day via a SET NX EX dedupe, not once per hashtag/call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { redisMock, sendDigestMock } = vi.hoisted(() => ({
  redisMock: { get: vi.fn(), set: vi.fn(), incrby: vi.fn(), expire: vi.fn() },
  sendDigestMock: vi.fn(),
}));

const mockAxiosGet = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { ...actual.default, get: (...args: unknown[]) => mockAxiosGet(...args) },
    isAxiosError: actual.isAxiosError,
  };
});
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));
vi.mock("@/lib/email/admin-alerts", () => ({
  sendHealthAlertDigest: sendDigestMock,
  sendCriticalAlert: vi.fn(),
}));

import { discoverTikTokByHashtag } from "@/lib/scrape/hashtag-discovery";

/** An empty `/api/search/video` page — makes strategy 1 yield nothing. */
const EMPTY_SEARCH_PAGE = {
  status: 200,
  data: { item_list: [], cursor: 0, has_more: 0 },
  headers: {},
};

/** The dead challenge/info response. */
const EMPTY_204 = { status: 204, data: "", headers: {} };

function urlsCalled(): string[] {
  return mockAxiosGet.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => {
  mockAxiosGet.mockReset();
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  sendDigestMock.mockReset().mockResolvedValue([]);
  process.env.RAPIDAPI_KEY = "test-key";
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("discoverTikTokByHashtag — /api/search/video is the path actually taken", () => {
  it("serves results from the search endpoint and never calls the dead challenge leg", async () => {
    mockAxiosGet.mockResolvedValue({
      status: 200,
      data: {
        item_list: [
          {
            id: "sv1",
            desc: "hi",
            author: { uniqueId: "creator1" },
            video: { cover: "https://cdn.example/sv1.jpg" },
            stats: { playCount: 9, diggCount: 1, commentCount: 0 },
            createTime: Math.floor(Date.now() / 1000),
          },
        ],
        cursor: 0, // non-advancing → single page
      },
      headers: {},
    });

    const result = await discoverTikTokByHashtag("fyp");

    expect(result.map((v) => v.platformVideoId)).toEqual(["sv1"]);
    expect(urlsCalled()).toEqual([expect.stringContaining("/api/search/video")]);
    expect(urlsCalled().some((u) => u.includes("/api/challenge/"))).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
  });

  it("tries search FIRST, and only then the dead challenge leg", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(EMPTY_SEARCH_PAGE)
      .mockResolvedValueOnce(EMPTY_204);

    await discoverTikTokByHashtag("fyp");

    expect(urlsCalled()).toEqual([
      expect.stringContaining("/api/search/video"),
      expect.stringContaining("/api/challenge/info"),
    ]);
  });
});

describe("discoverTikTokByHashtag — challenge/info empty-204 degrade (fallback leg)", () => {
  it("returns [] (best-effort) when search is empty and challenge/info comes back 204", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(EMPTY_SEARCH_PAGE)
      .mockResolvedValueOnce(EMPTY_204);

    const result = await discoverTikTokByHashtag("fyp");

    expect(result).toEqual([]);
  });

  it("fires exactly ONE WARN digest alert, deduped via SET NX EX", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(EMPTY_SEARCH_PAGE)
      .mockResolvedValueOnce(EMPTY_204);

    await discoverTikTokByHashtag("fyp");
    await vi.waitFor(() => expect(sendDigestMock).toHaveBeenCalledTimes(1));

    expect(redisMock.set).toHaveBeenCalledWith(
      expect.stringMatching(/^tiktok-hashtag:challenge-info-dead:\d{4}-\d{2}-\d{2}$/),
      "1",
      "EX",
      48 * 60 * 60,
      "NX",
    );
    const [rows] = sendDigestMock.mock.calls[0];
    expect(rows).toHaveLength(1);
    expect(rows[0].severity).toBe("WARN");
    expect(rows[0].source).toBe("hashtag-discovery");
    expect(rows[0].code).toBe("tiktok-challenge-info-empty-204");
    expect(rows[0].message).toContain("204");
    // The message must no longer claim discovery is dead — it must point at the
    // live replacement so an operator reading the digest is not misled.
    expect(rows[0].message).toContain("/api/search/video");
  });

  it("does NOT alert again the same day (dedupe key already claimed)", async () => {
    redisMock.set.mockResolvedValue(null); // NX lost — someone alerted today
    mockAxiosGet
      .mockResolvedValueOnce(EMPTY_SEARCH_PAGE)
      .mockResolvedValueOnce(EMPTY_204)
      .mockResolvedValueOnce(EMPTY_SEARCH_PAGE)
      .mockResolvedValueOnce(EMPTY_204);

    await discoverTikTokByHashtag("fyp");
    await discoverTikTokByHashtag("study");

    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
  });

  it("does NOT alert on a normal (non-204) 'no challenge id' miss", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(EMPTY_SEARCH_PAGE)
      .mockResolvedValueOnce({
        status: 200,
        data: { challengeInfo: { challenge: {} } }, // no id, but a real 200 JSON reply
        headers: {},
      });

    const result = await discoverTikTokByHashtag("some-obscure-tag");

    expect(result).toEqual([]);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
  });

  it("alert failure never breaks the best-effort discovery contract", async () => {
    redisMock.set.mockRejectedValue(new Error("redis write down"));
    mockAxiosGet
      .mockResolvedValueOnce(EMPTY_SEARCH_PAGE)
      .mockResolvedValueOnce(EMPTY_204);

    const result = await discoverTikTokByHashtag("fyp");

    expect(result).toEqual([]);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
  });

  it("still serves videos if the provider ever REPAIRS the challenge leg", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(EMPTY_SEARCH_PAGE)
      .mockResolvedValueOnce({
        status: 200,
        data: { challengeInfo: { challenge: { id: "CH1" } } },
        headers: {},
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          data: {
            itemList: [
              {
                id: "hv1",
                author: { uniqueId: "creator1" },
                stats: { playCount: 5 },
                createTime: Math.floor(Date.now() / 1000),
              },
            ],
          },
        },
        headers: {},
      });

    const result = await discoverTikTokByHashtag("fitness");

    expect(result.map((v) => v.platformVideoId)).toEqual(["hv1"]);
    expect(result[0].creatorHandle).toBe("creator1");
    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
  });
});
