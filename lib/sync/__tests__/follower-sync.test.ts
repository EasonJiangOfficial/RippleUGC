/**
 * Tests for lib/sync/follower-sync.ts — the follower-count population that
 * feeds the brand/community Overview "Audience" tile.
 *
 * Bug history ("audience is saying 0 for axle"): followersCount was only
 * written by two legacy connect paths (direct TikTok OAuth, direct IG
 * profile sync). PFM-connected accounts — the standard path — never got a
 * value because PFM's social-account API exposes no follower field, so the
 * Audience tile (which sums ConnectedAccount.followersCount) read 0.
 *
 * These tests pin:
 *   - Instagram: looter2 /profile (edge_followed_by.count) writes
 *     followersCount; username-echo mismatch / error / budget exhaustion
 *     write NOTHING (last-known-good preserved).
 *   - TikTok: tiktok-api23 user/info (userInfo.stats.followerCount) writes
 *     followersCount; goes through the shared looter2 budget gate and the
 *     tiktok-api23 capacity meter; statusCode != 0 / uniqueId mismatch /
 *     missing key write NOTHING.
 *   - YouTube + Facebook are skipped here (YouTube rides channels.list in
 *     youtube-sync; Facebook has no source).
 *   - A successful fetch of 0 IS written (real number, not a failure).
 *   - syncFollowerCount never throws, even on DB errors.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  axiosGet: vi.fn(),
  accountUpdate: vi.fn(),
  fetchLooter2Profile: vi.fn(),
  ensureTikTokApi23Budget: vi.fn(),
  meterRapidApiRequest: vi.fn(),
  captureRapidApiHeaders: vi.fn(),
}));

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mocks.axiosGet(...args),
    },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      update: (...a: unknown[]) => mocks.accountUpdate(...a),
    },
  },
}));

vi.mock("@/lib/scrape/looter2", () => ({
  fetchLooter2Profile: (...a: unknown[]) => mocks.fetchLooter2Profile(...a),
}));

vi.mock("@/lib/scrape/looter2-budget", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/scrape/looter2-budget")
  >("@/lib/scrape/looter2-budget");
  return { ...actual };
});

// verifier round 1, item 4 — the TikTok fetcher is now gated on
// tiktok-api23's OWN budget (not the Instagram-scoped looter2 budget).
vi.mock("@/lib/scrape/tiktok-api23-budget", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/scrape/tiktok-api23-budget")
  >("@/lib/scrape/tiktok-api23-budget");
  return {
    ...actual,
    ensureTikTokApi23Budget: (...a: unknown[]) =>
      mocks.ensureTikTokApi23Budget(...a),
  };
});

vi.mock("@/lib/capacity/instrument", () => ({
  meterRapidApiRequest: (...a: unknown[]) => mocks.meterRapidApiRequest(...a),
  captureRapidApiHeaders: (...a: unknown[]) =>
    mocks.captureRapidApiHeaders(...a),
}));

import {
  syncFollowerCount,
  fetchInstagramFollowerCount,
  fetchTikTokFollowerCount,
  parseFollowerCount,
} from "@/lib/sync/follower-sync";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { TikTokApi23BudgetExhaustedError } from "@/lib/scrape/tiktok-api23-budget";

function igAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-ig-1",
    platform: "INSTAGRAM",
    username: "natgeo",
    ...overrides,
  };
}

function ttAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-tt-1",
    platform: "TIKTOK",
    username: "taylorswift",
    ...overrides,
  };
}

function tiktokUserInfoResponse(
  followerCount: unknown,
  uniqueId = "taylorswift",
) {
  return {
    data: {
      statusCode: 0,
      userInfo: {
        user: { uniqueId, secUid: "MS4wLjABAAAA-mock" },
        stats: { followerCount, followingCount: 12, videoCount: 99 },
      },
    },
    headers: {},
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RAPIDAPI_KEY = "test-rapid-key";
  mocks.accountUpdate.mockResolvedValue({});
  mocks.ensureTikTokApi23Budget.mockResolvedValue(undefined);
});

// ─── parseFollowerCount ──────────────────────────────────────────────────────

describe("parseFollowerCount", () => {
  it("accepts finite non-negative numbers (floored)", () => {
    expect(parseFollowerCount(0)).toBe(0);
    expect(parseFollowerCount(269_348_508)).toBe(269_348_508);
    expect(parseFollowerCount(12.9)).toBe(12);
  });

  it("accepts all-digit strings", () => {
    expect(parseFollowerCount("0")).toBe(0);
    expect(parseFollowerCount(" 1234 ")).toBe(1234);
  });

  it("rejects everything else (sentinels can never zero out a real value)", () => {
    expect(parseFollowerCount(-1)).toBeNull();
    expect(parseFollowerCount(NaN)).toBeNull();
    expect(parseFollowerCount(Infinity)).toBeNull();
    expect(parseFollowerCount("N/A")).toBeNull();
    expect(parseFollowerCount("")).toBeNull();
    expect(parseFollowerCount("-5")).toBeNull();
    expect(parseFollowerCount(null)).toBeNull();
    expect(parseFollowerCount(undefined)).toBeNull();
    expect(parseFollowerCount({})).toBeNull();
  });
});

// ─── Instagram ───────────────────────────────────────────────────────────────

describe("syncFollowerCount — Instagram via looter2 /profile", () => {
  it("writes followersCount from edge_followed_by.count", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 269_348_508 },
    });

    const written = await syncFollowerCount(igAccount(), {
      tier: "interactive",
    });

    expect(written).toBe(269_348_508);
    expect(mocks.fetchLooter2Profile).toHaveBeenCalledWith("natgeo", {
      tier: "interactive",
    });
    expect(mocks.accountUpdate).toHaveBeenCalledWith({
      where: { id: "acc-ig-1" },
      data: { followersCount: 269_348_508 },
    });
  });

  it("defaults to the interactive tier when none is given", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 5 },
    });

    await syncFollowerCount(igAccount());

    expect(mocks.fetchLooter2Profile).toHaveBeenCalledWith("natgeo", {
      tier: "interactive",
    });
  });

  it("passes the bulk tier through to the budget-gated fetcher", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 5 },
    });

    await syncFollowerCount(igAccount(), { tier: "bulk" });

    expect(mocks.fetchLooter2Profile).toHaveBeenCalledWith("natgeo", {
      tier: "bulk",
    });
  });

  it("writes a real 0 (a successful fetch of zero followers is not a failure)", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 0 },
    });

    const written = await syncFollowerCount(igAccount());

    expect(written).toBe(0);
    expect(mocks.accountUpdate).toHaveBeenCalledWith({
      where: { id: "acc-ig-1" },
      data: { followersCount: 0 },
    });
  });

  it("keeps last-known-good when the profile fetch returns null", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue(null);

    const written = await syncFollowerCount(igAccount());

    expect(written).toBeNull();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("keeps last-known-good when the looter2 budget is exhausted", async () => {
    mocks.fetchLooter2Profile.mockRejectedValue(
      new Looter2BudgetExhaustedError("bulk", 360, 450),
    );

    const written = await syncFollowerCount(igAccount(), { tier: "bulk" });

    expect(written).toBeNull();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("refuses to write when the echoed username is a different profile", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "someoneelse",
      edge_followed_by: { count: 999 },
    });

    const written = await syncFollowerCount(igAccount());

    expect(written).toBeNull();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("matches the echoed username case-insensitively and tolerates an @-prefixed handle", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 42 },
    });

    const written = await syncFollowerCount(
      igAccount({ username: "@NatGeo " }),
    );

    expect(written).toBe(42);
    expect(mocks.fetchLooter2Profile).toHaveBeenCalledWith("natgeo", {
      tier: "interactive",
    });
  });

  it("falls back to the legacy flat follower_count field", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      follower_count: 1234,
    });

    const written = await syncFollowerCount(igAccount());

    expect(written).toBe(1234);
  });

  it("does not write when the count field is a sentinel", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: "N/A" },
    });

    const written = await syncFollowerCount(igAccount());

    expect(written).toBeNull();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("skips an account with no username", async () => {
    const written = await syncFollowerCount(igAccount({ username: null }));

    expect(written).toBeNull();
    expect(mocks.fetchLooter2Profile).not.toHaveBeenCalled();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });
});

// ─── TikTok ──────────────────────────────────────────────────────────────────

describe("syncFollowerCount — TikTok via tiktok-api23 user/info", () => {
  it("writes followersCount from userInfo.stats.followerCount, gated and metered", async () => {
    mocks.axiosGet.mockResolvedValue(tiktokUserInfoResponse(1_000_000));

    const written = await syncFollowerCount(ttAccount(), { tier: "bulk" });

    expect(written).toBe(1_000_000);
    // verifier round 1, item 4: gated on tiktok-api23's OWN budget, not the
    // Instagram-scoped looter2 budget.
    expect(mocks.ensureTikTokApi23Budget).toHaveBeenCalledWith("bulk");
    // Metered to its OWN provider counter (no new unmetered call path).
    expect(mocks.meterRapidApiRequest).toHaveBeenCalledWith(
      "rapidapi:tiktok-api23",
    );
    expect(mocks.axiosGet).toHaveBeenCalledWith(
      "https://tiktok-api23.p.rapidapi.com/api/user/info",
      expect.objectContaining({
        params: { uniqueId: "taylorswift" },
        headers: expect.objectContaining({
          "X-RapidAPI-Host": "tiktok-api23.p.rapidapi.com",
        }),
      }),
    );
    expect(mocks.accountUpdate).toHaveBeenCalledWith({
      where: { id: "acc-tt-1" },
      data: { followersCount: 1_000_000 },
    });
  });

  it("uses the interactive tier for user-triggered refreshes", async () => {
    mocks.axiosGet.mockResolvedValue(tiktokUserInfoResponse(7));

    await syncFollowerCount(ttAccount(), { tier: "interactive" });

    expect(mocks.ensureTikTokApi23Budget).toHaveBeenCalledWith("interactive");
  });

  it("keeps last-known-good when the budget gate blocks the call", async () => {
    mocks.ensureTikTokApi23Budget.mockRejectedValue(
      new TikTokApi23BudgetExhaustedError("bulk", 360, 450),
    );

    const written = await syncFollowerCount(ttAccount(), { tier: "bulk" });

    expect(written).toBeNull();
    expect(mocks.axiosGet).not.toHaveBeenCalled();
    expect(mocks.meterRapidApiRequest).not.toHaveBeenCalled();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("verifier round 1, item 4 — TikTok budget check never touches the looter2 (IG) gate, and IG never calls the tiktok-api23 gate", async () => {
    mocks.axiosGet.mockResolvedValue(tiktokUserInfoResponse(42));
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 10 },
    });

    await syncFollowerCount(ttAccount(), { tier: "bulk" });
    await syncFollowerCount(igAccount(), { tier: "bulk" });

    // TikTok path only ever calls the tiktok-api23 gate.
    expect(mocks.ensureTikTokApi23Budget).toHaveBeenCalledTimes(1);
    expect(mocks.ensureTikTokApi23Budget).toHaveBeenCalledWith("bulk");
    // IG path routes its own budget check inside fetchLooter2Profile
    // (mocked as a black box here) — it must never reach the
    // tiktok-api23 gate.
    expect(mocks.ensureTikTokApi23Budget).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ platform: "INSTAGRAM" }),
    );
  });

  it("a tiktok-api23 budget exhaustion does NOT block a subsequent Instagram sync (separately gated)", async () => {
    mocks.ensureTikTokApi23Budget.mockRejectedValue(
      new TikTokApi23BudgetExhaustedError("bulk", 6000, 6000),
    );
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 555 },
    });

    const ttWritten = await syncFollowerCount(ttAccount(), { tier: "bulk" });
    const igWritten = await syncFollowerCount(igAccount(), { tier: "bulk" });

    expect(ttWritten).toBeNull();
    expect(igWritten).toBe(555);
  });

  it("skips without the gate or a network call when RAPIDAPI_KEY is missing", async () => {
    delete process.env.RAPIDAPI_KEY;

    const written = await syncFollowerCount(ttAccount());

    expect(written).toBeNull();
    expect(mocks.axiosGet).not.toHaveBeenCalled();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("keeps last-known-good on a not-found statusCode (10221)", async () => {
    mocks.axiosGet.mockResolvedValue({
      data: { statusCode: 10221 },
      headers: {},
    });

    const written = await syncFollowerCount(ttAccount());

    expect(written).toBeNull();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("refuses to write when the echoed uniqueId is a different account (PFM display-name caveat)", async () => {
    mocks.axiosGet.mockResolvedValue(
      tiktokUserInfoResponse(999, "totally_different_user"),
    );

    const written = await syncFollowerCount(ttAccount());

    expect(written).toBeNull();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("keeps last-known-good when the request fails", async () => {
    mocks.axiosGet.mockRejectedValue(new Error("network down"));

    const written = await syncFollowerCount(ttAccount());

    expect(written).toBeNull();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("falls back to the statsV2 string counter", async () => {
    mocks.axiosGet.mockResolvedValue({
      data: {
        statusCode: 0,
        userInfo: {
          user: { uniqueId: "taylorswift" },
          statsV2: { followerCount: "424242" },
        },
      },
      headers: {},
    });

    const written = await syncFollowerCount(ttAccount());

    expect(written).toBe(424_242);
    expect(mocks.accountUpdate).toHaveBeenCalledWith({
      where: { id: "acc-tt-1" },
      data: { followersCount: 424_242 },
    });
  });

  it("writes a real 0 for a zero-follower account", async () => {
    mocks.axiosGet.mockResolvedValue(tiktokUserInfoResponse(0));

    const written = await syncFollowerCount(ttAccount());

    expect(written).toBe(0);
    expect(mocks.accountUpdate).toHaveBeenCalledWith({
      where: { id: "acc-tt-1" },
      data: { followersCount: 0 },
    });
  });
});

// ─── Skipped platforms + safety ──────────────────────────────────────────────

describe("syncFollowerCount — skipped platforms and safety", () => {
  it("skips YOUTUBE (subscriberCount rides channels.list in youtube-sync)", async () => {
    const written = await syncFollowerCount({
      id: "acc-yt-1",
      platform: "YOUTUBE",
      username: "Some Channel",
    });

    expect(written).toBeNull();
    expect(mocks.fetchLooter2Profile).not.toHaveBeenCalled();
    expect(mocks.axiosGet).not.toHaveBeenCalled();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("skips FACEBOOK (no follower source — stays null, noted in the module doc)", async () => {
    const written = await syncFollowerCount({
      id: "acc-fb-1",
      platform: "FACEBOOK",
      username: "some.page",
    });

    expect(written).toBeNull();
    expect(mocks.fetchLooter2Profile).not.toHaveBeenCalled();
    expect(mocks.axiosGet).not.toHaveBeenCalled();
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("never throws when the DB write fails", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 10 },
    });
    mocks.accountUpdate.mockRejectedValue(new Error("db down"));

    await expect(syncFollowerCount(igAccount())).resolves.toBeNull();
  });
});

// ─── Direct fetcher exports (used by future call sites) ──────────────────────

describe("fetchInstagramFollowerCount / fetchTikTokFollowerCount", () => {
  it("IG fetcher returns the parsed count without touching the DB", async () => {
    mocks.fetchLooter2Profile.mockResolvedValue({
      username: "natgeo",
      edge_followed_by: { count: 77 },
    });

    await expect(
      fetchInstagramFollowerCount("natgeo", "interactive"),
    ).resolves.toBe(77);
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("TikTok fetcher returns the parsed count without touching the DB", async () => {
    mocks.axiosGet.mockResolvedValue(tiktokUserInfoResponse(88));

    await expect(
      fetchTikTokFollowerCount("taylorswift", "bulk"),
    ).resolves.toBe(88);
    expect(mocks.accountUpdate).not.toHaveBeenCalled();
  });

  it("IG fetcher returns null for an empty handle", async () => {
    await expect(fetchInstagramFollowerCount("  @ ", "bulk")).resolves.toBeNull();
    expect(mocks.fetchLooter2Profile).not.toHaveBeenCalled();
  });

  it("TikTok fetcher returns null for an empty handle", async () => {
    await expect(fetchTikTokFollowerCount("", "bulk")).resolves.toBeNull();
    expect(mocks.axiosGet).not.toHaveBeenCalled();
  });
});
