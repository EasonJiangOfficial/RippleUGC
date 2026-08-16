/**
 * Partner scrape client — the guessed HTTP shape lives HERE and nowhere else.
 * Classifies 401/403 as CONFIG, 429 as rate-limit, 5xx/timeout as transient,
 * and trips an in-process circuit breaker so a dead partner cannot hang the worker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyPartnerAnalyticsStatus,
  fetchPartnerAnalytics,
  parsePartnerAnalyticsResponse,
  resetPartnerAnalyticsBreaker,
} from "../client";
import {
  PartnerAnalyticsCircuitOpenError,
  PartnerAnalyticsConfigError,
  PartnerAnalyticsRateLimitError,
  PartnerAnalyticsTransientError,
} from "../errors";

beforeEach(() => {
  resetPartnerAnalyticsBreaker();
});

afterEach(() => {
  resetPartnerAnalyticsBreaker();
});

describe("classifyPartnerAnalyticsStatus", () => {
  it("treats 401/403 as CONFIG (operator-fixable, never a creator grant)", () => {
    expect(classifyPartnerAnalyticsStatus(401)).toBe("CONFIG");
    expect(classifyPartnerAnalyticsStatus(403)).toBe("CONFIG");
  });

  it("treats 429 as RATE_LIMIT", () => {
    expect(classifyPartnerAnalyticsStatus(429)).toBe("RATE_LIMIT");
  });

  it("treats 5xx as TRANSIENT", () => {
    expect(classifyPartnerAnalyticsStatus(500)).toBe("TRANSIENT");
    expect(classifyPartnerAnalyticsStatus(503)).toBe("TRANSIENT");
  });

  it("treats 2xx as OK", () => {
    expect(classifyPartnerAnalyticsStatus(200)).toBe("OK");
  });
});

describe("parsePartnerAnalyticsResponse — isolated guess", () => {
  it("reads the guessed { results: [{ handle, unknown, posts }] } envelope", () => {
    expect(
      parsePartnerAnalyticsResponse({
        results: [
          {
            handle: "foo",
            unknown: false,
            posts: [
              {
                url: "https://www.tiktok.com/@foo/video/1",
                id: "1",
                views: 10,
                likes: 2,
                comments: 1,
              },
            ],
          },
        ],
      }),
    ).toEqual({
      results: [
        {
          handle: "foo",
          unknown: false,
          posts: [
            {
              url: "https://www.tiktok.com/@foo/video/1",
              id: "1",
              views: 10,
              likes: 2,
              comments: 1,
              postedAt: null,
            },
          ],
        },
      ],
    });
  });

  it("keeps platform on each result so the same handle can exist on two platforms", () => {
    expect(
      parsePartnerAnalyticsResponse({
        results: [
          { handle: "foo", platform: "INSTAGRAM", posts: [] },
          { handle: "foo", platform: "TIKTOK", posts: [] },
        ],
      }),
    ).toEqual({
      results: [
        { handle: "foo", platform: "INSTAGRAM", unknown: false, posts: [] },
        { handle: "foo", platform: "TIKTOK", unknown: false, posts: [] },
      ],
    });
  });

  it("returns an empty result list for a malformed body rather than throwing", () => {
    expect(parsePartnerAnalyticsResponse({ nope: true })).toEqual({
      results: [],
    });
    expect(parsePartnerAnalyticsResponse(null)).toEqual({ results: [] });
  });
});

describe("fetchPartnerAnalytics", () => {
  const config = {
    apiUrl: "https://partner.example/api",
    apiToken: "tok",
  };

  it("POSTs the guessed accounts envelope with the bearer token", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    await fetchPartnerAnalytics({
      config,
      accounts: [{ platform: "TIKTOK", handle: "foo" }],
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const [url, init] = call;
    expect(String(url)).toContain("https://partner.example/api");
    expect(init).toEqual(
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
        }),
      }),
    );
    expect(JSON.parse(String(init.body))).toEqual({
      accounts: [{ platform: "TIKTOK", handle: "foo" }],
    });
  });

  it("throws PartnerAnalyticsConfigError on 401 — never a creator-facing grant", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 401 }));
    await expect(
      fetchPartnerAnalytics({
        config,
        accounts: [{ platform: "TIKTOK", handle: "foo" }],
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(PartnerAnalyticsConfigError);
  });

  it("throws PartnerAnalyticsRateLimitError on 429", async () => {
    const fetchImpl = vi.fn(async () => new Response("slow", { status: 429 }));
    await expect(
      fetchPartnerAnalytics({
        config,
        accounts: [{ platform: "TIKTOK", handle: "foo" }],
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(PartnerAnalyticsRateLimitError);
  });

  it("throws PartnerAnalyticsTransientError on 5xx", async () => {
    const fetchImpl = vi.fn(async () => new Response("down", { status: 503 }));
    await expect(
      fetchPartnerAnalytics({
        config,
        accounts: [{ platform: "TIKTOK", handle: "foo" }],
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(PartnerAnalyticsTransientError);
  });

  it("throws PartnerAnalyticsTransientError on timeout / network", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("aborted");
    });
    await expect(
      fetchPartnerAnalytics({
        config,
        accounts: [{ platform: "TIKTOK", handle: "foo" }],
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(PartnerAnalyticsTransientError);
  });

  it("opens the circuit after consecutive transient failures and fast-fails the next call", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("socket hang up");
    });
    for (let i = 0; i < 5; i++) {
      await expect(
        fetchPartnerAnalytics({
          config,
          accounts: [{ platform: "TIKTOK", handle: "foo" }],
          fetchImpl,
        }),
      ).rejects.toBeInstanceOf(PartnerAnalyticsTransientError);
    }
    await expect(
      fetchPartnerAnalytics({
        config,
        accounts: [{ platform: "TIKTOK", handle: "foo" }],
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(PartnerAnalyticsCircuitOpenError);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });
});
