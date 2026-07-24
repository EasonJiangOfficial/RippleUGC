/**
 * TikTok hashtag discovery — graceful degrade when tiktok-api23's
 * /api/challenge/info endpoint returns its broken empty-204 response
 * (LIVE-VERIFIED 2026-07 against real hashtags, incl. #fyp — see
 * lib/scrape/hashtag-discovery.ts's tiktokHashtagViaRapidApi doc).
 *
 * Covers:
 *   - discoverTikTokByHashtag still returns [] (best-effort contract) when
 *     challenge/info comes back 204, distinguishing it from a generic
 *     "no challenge id" miss via the thrown error's message.
 *   - The admin alert fires ONCE per UTC day (SET NX EX dedupe), not once
 *     per hashtag/call — mirrors tiktok-api23-budget.test.ts's pattern.
 *   - A normal (non-204) "no challenge id" response does NOT fire the alert.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { redisMock, sendDigestMock } = vi.hoisted(() => ({
  redisMock: { get: vi.fn(), set: vi.fn(), incrby: vi.fn(), expire: vi.fn() },
  sendDigestMock: vi.fn(),
}));

const mockAxiosGet = vi.fn();
const mockExecFile = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { ...actual.default, get: (...args: unknown[]) => mockAxiosGet(...args) },
    isAxiosError: actual.isAxiosError,
  };
});
vi.mock("child_process", () => ({
  execFile: (...args: unknown[]) => mockExecFile(...args),
}));
vi.mock("@/lib/scrape/proxy", () => ({ getProxyConfig: () => ({}) }));
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));
vi.mock("@/lib/email/admin-alerts", () => ({
  sendHealthAlertDigest: sendDigestMock,
  sendCriticalAlert: vi.fn(),
}));

import { discoverTikTokByHashtag } from "@/lib/scrape/hashtag-discovery";

/** Force yt-dlp (Strategy 1) to fail so the RapidAPI leg is exercised. */
function ytDlpFails(): void {
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, cb: unknown) => {
      (cb as (e: Error | null, out: string, err: string) => void)(
        new Error("yt-dlp boom"),
        "",
        "boom",
      );
    },
  );
}

beforeEach(() => {
  mockAxiosGet.mockReset();
  mockExecFile.mockReset();
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  sendDigestMock.mockReset().mockResolvedValue([]);
  process.env.RAPIDAPI_KEY = "test-key";
  ytDlpFails();
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("discoverTikTokByHashtag — challenge/info empty-204 degrade", () => {
  it("returns [] (best-effort) when challenge/info comes back 204", async () => {
    mockAxiosGet.mockResolvedValueOnce({ status: 204, data: "", headers: {} });

    const result = await discoverTikTokByHashtag("fyp");

    expect(result).toEqual([]);
  });

  it("fires exactly ONE WARN digest alert, deduped via SET NX EX", async () => {
    mockAxiosGet.mockResolvedValueOnce({ status: 204, data: "", headers: {} });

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
  });

  it("does NOT alert again the same day (dedupe key already claimed)", async () => {
    redisMock.set.mockResolvedValue(null); // NX lost — someone alerted today
    mockAxiosGet
      .mockResolvedValueOnce({ status: 204, data: "", headers: {} })
      .mockResolvedValueOnce({ status: 204, data: "", headers: {} });
    ytDlpFails();

    await discoverTikTokByHashtag("fyp");
    ytDlpFails();
    await discoverTikTokByHashtag("study");

    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
  });

  it("does NOT alert on a normal (non-204) 'no challenge id' miss", async () => {
    mockAxiosGet.mockResolvedValueOnce({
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
    mockAxiosGet.mockResolvedValueOnce({ status: 204, data: "", headers: {} });

    const result = await discoverTikTokByHashtag("fyp");

    expect(result).toEqual([]);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
  });
});
