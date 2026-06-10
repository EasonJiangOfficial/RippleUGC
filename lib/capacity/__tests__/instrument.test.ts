/**
 * Tests for the provider instrumentation helpers — they must be fire-and-forget,
 * fail-open, and correctly capture RapidAPI rate-limit headers from both fetch
 * Headers and plain axios records.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { redisMock, incrMock } = vi.hoisted(() => ({
  redisMock: { set: vi.fn() },
  incrMock: vi.fn(),
}));

vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));
vi.mock("../counters", () => ({ incrUsage: incrMock }));

import {
  meterRapidApiRequest,
  meterPostForMePublish,
  meterOpenAiEmbedding,
  captureRapidApiHeaders,
} from "../instrument";

beforeEach(() => {
  redisMock.set.mockReset().mockResolvedValue("OK");
  incrMock.mockReset().mockResolvedValue(undefined);
});

describe("meter* — increment the right counter", () => {
  it("RapidAPI request → monthly counter PLUS the per-day bucket (budget gate)", () => {
    meterRapidApiRequest("rapidapi:tiktok-api23");
    expect(incrMock).toHaveBeenCalledTimes(2);
    expect(incrMock).toHaveBeenCalledWith("rapidapi:tiktok-api23", 1, "month");
    // The day bucket feeds the looter2 daily budget gate
    // (lib/scrape/looter2-budget.ts) and per-day visibility.
    expect(incrMock).toHaveBeenCalledWith("rapidapi:tiktok-api23", 1, "day");
  });

  it("PFM publish → monthly counter", () => {
    meterPostForMePublish();
    expect(incrMock).toHaveBeenCalledWith("post-for-me", 1, "month");
  });

  it("OpenAI embedding → approx tokens (chars/4, ceil)", () => {
    meterOpenAiEmbedding(1000);
    expect(incrMock).toHaveBeenCalledWith("openai:embeddings", 250, "month");
  });

  it("OpenAI embedding with non-positive chars is a no-op", () => {
    meterOpenAiEmbedding(0);
    meterOpenAiEmbedding(-5);
    expect(incrMock).not.toHaveBeenCalled();
  });
});

describe("captureRapidApiHeaders — fetch Headers", () => {
  it("stashes remaining + limit from a Headers-like object", () => {
    const headers = new Headers({
      "x-ratelimit-requests-remaining": "950",
      "x-ratelimit-requests-limit": "1000",
    });
    captureRapidApiHeaders("tiktok-api23.p.rapidapi.com", headers);
    expect(redisMock.set).toHaveBeenCalledTimes(1);
    const [key, payload] = redisMock.set.mock.calls[0];
    expect(key).toBe("usage:rapidapi:tiktok-api23.p.rapidapi.com:headers");
    const parsed = JSON.parse(payload as string);
    expect(parsed.remaining).toBe(950);
    expect(parsed.limit).toBe(1000);
  });
});

describe("captureRapidApiHeaders — axios record", () => {
  it("stashes from a plain lowercased record", () => {
    captureRapidApiHeaders("host", {
      "x-ratelimit-requests-remaining": "100",
      "x-ratelimit-requests-limit": "500",
    });
    const parsed = JSON.parse(redisMock.set.mock.calls[0][1] as string);
    expect(parsed.remaining).toBe(100);
    expect(parsed.limit).toBe(500);
  });

  it("missing headers → no write (best-effort)", () => {
    captureRapidApiHeaders("host", { "content-type": "application/json" });
    expect(redisMock.set).not.toHaveBeenCalled();
  });

  it("only one of the two headers present → no write", () => {
    captureRapidApiHeaders("host", {
      "x-ratelimit-requests-remaining": "100",
    });
    expect(redisMock.set).not.toHaveBeenCalled();
  });

  it("a Redis throw is swallowed (fail-open)", () => {
    redisMock.set.mockReturnValueOnce({ catch: (fn: () => void) => fn() });
    expect(() =>
      captureRapidApiHeaders("host", {
        "x-ratelimit-requests-remaining": "1",
        "x-ratelimit-requests-limit": "2",
      }),
    ).not.toThrow();
  });
});
