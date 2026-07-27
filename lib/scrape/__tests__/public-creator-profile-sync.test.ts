/**
 * Tests for lib/scrape/public-creator-profile-sync.ts — the root-cause fix
 * for PublicCreator.followerCount / profilePicUrl measuring 628/628 NULL in
 * production (2026-07-24). See the module doc for the full rationale:
 * these are PROFILE-level fields the existing feed/post scrape never
 * touches, so this wires in a dedicated (cadence- and budget-gated) profile
 * fetch, reusing the thumbnail-mirror machinery for durable avatar storage.
 *
 * Pinned invariants:
 *   - A follower count of literal 0 is a REAL value and must be written; an
 *     ABSENT upstream field must leave the column untouched (never coerced
 *     to 0 or "").
 *   - An avatar is only ever persisted once durably mirrored — a raw
 *     (expiring) CDN URL is never written to profilePicUrl.
 *   - Cadence: a recent profileSyncedAt skips the network call entirely; a
 *     soft failure (budget exhausted, network error, mismatched echo) does
 *     NOT advance profileSyncedAt, so the next refresh retries instead of
 *     waiting out the full interval.
 *   - Nothing in this module ever throws — a hiccup here must not turn a
 *     successful video scrape into a failed refresh.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  axiosGet: vi.fn(),
  fetchLooter2Profile: vi.fn(),
  ensureTikTokApi23Budget: vi.fn(),
  meterRapidApiRequest: vi.fn(),
  captureRapidApiHeaders: vi.fn(),
  mirrorThumbnailToStorage: vi.fn(),
  isDurableThumbnailUrl: vi.fn(),
}));

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mocks.axiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/scrape/looter2", () => ({
  fetchLooter2Profile: (...a: unknown[]) => mocks.fetchLooter2Profile(...a),
}));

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

vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({
  mirrorThumbnailToStorage: (...a: unknown[]) =>
    mocks.mirrorThumbnailToStorage(...a),
  isDurableThumbnailUrl: (...a: unknown[]) => mocks.isDurableThumbnailUrl(...a),
}));

import {
  isProfileSyncDue,
  extractInstagramProfileSnapshot,
  extractTikTokProfileSnapshot,
  fetchInstagramProfileSnapshot,
  fetchTikTokProfileSnapshot,
  syncPublicCreatorProfile,
  extractDisplayName,
  PROFILE_SYNC_INTERVAL_MS,
} from "@/lib/scrape/public-creator-profile-sync";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { TikTokApi23BudgetExhaustedError } from "@/lib/scrape/tiktok-api23-budget";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RAPIDAPI_KEY = "test-rapid-key";
  mocks.isDurableThumbnailUrl.mockReturnValue(false);
  mocks.mirrorThumbnailToStorage.mockResolvedValue({
    url: "https://media.rippleugc.com/inspiration/example-videos/creator-avatar-c1.jpg",
    durable: true,
  });
});

// ─── isProfileSyncDue ────────────────────────────────────────────────────────

describe("isProfileSyncDue", () => {
  const now = new Date("2026-07-24T00:00:00.000Z");

  it("is due when never synced (null)", () => {
    expect(isProfileSyncDue(null, now)).toBe(true);
  });

  it("is NOT due just under the interval", () => {
    const synced = new Date(now.getTime() - PROFILE_SYNC_INTERVAL_MS + 1000);
    expect(isProfileSyncDue(synced, now)).toBe(false);
  });

  it("is due exactly at the interval boundary", () => {
    const synced = new Date(now.getTime() - PROFILE_SYNC_INTERVAL_MS);
    expect(isProfileSyncDue(synced, now)).toBe(true);
  });

  it("is due well past the interval", () => {
    const synced = new Date(now.getTime() - PROFILE_SYNC_INTERVAL_MS * 3);
    expect(isProfileSyncDue(synced, now)).toBe(true);
  });
});

// ─── extractInstagramProfileSnapshot ────────────────────────────────────────

describe("extractInstagramProfileSnapshot", () => {
  it("extracts followerCount + avatar from a realistic live payload", () => {
    const payload = {
      status: true,
      username: "natgeo",
      full_name: "National Geographic",
      edge_followed_by: { count: 269_348_508 },
      profile_pic_url: "https://scontent.cdninstagram.com/signed/avatar.jpg",
    };
    expect(extractInstagramProfileSnapshot(payload, "natgeo")).toEqual({
      followerCount: 269_348_508,
      avatarUrl: "https://scontent.cdninstagram.com/signed/avatar.jpg",
      // REWRITTEN 2026-07-26: ProfileSnapshot now also carries displayName.
      // `full_name` was already sitting in this exact fixture and we were
      // throwing it away, which is why displayName measured NULL on 630/630
      // production rows. Same billed call, zero extra cost.
      displayName: "National Geographic",
    });
  });

  it("leaves BOTH fields null when the upstream payload has neither — never 0 or empty string", () => {
    const payload = { status: true, username: "emptyacct" };
    expect(extractInstagramProfileSnapshot(payload, "emptyacct")).toEqual({
      followerCount: null,
      avatarUrl: null,
      displayName: null,
    });
  });

  it("treats a real 0 follower count as a real value, not absent", () => {
    const payload = {
      username: "brandnew",
      edge_followed_by: { count: 0 },
    };
    expect(
      extractInstagramProfileSnapshot(payload, "brandnew")?.followerCount,
    ).toBe(0);
  });

  it("falls back to follower_count / followers_count when edge_followed_by is absent", () => {
    expect(
      extractInstagramProfileSnapshot(
        { username: "legacy", follower_count: "4200" },
        "legacy",
      )?.followerCount,
    ).toBe(4200);
  });

  it("returns null (not a partial snapshot) on a mismatched username echo", () => {
    const payload = {
      username: "someone-else",
      edge_followed_by: { count: 99 },
      profile_pic_url: "https://cdn/wrong.jpg",
    };
    expect(extractInstagramProfileSnapshot(payload, "natgeo")).toBeNull();
  });
});

// ─── displayName capture (2026-07-26) ───────────────────────────────────────
//
// PublicCreator.displayName measured NULL on 630/630 production rows — never
// written by any code path since the column was added. Both providers already
// return the name inside a payload these extractors already parse, so this is
// a pure "stop discarding it" fix: zero extra API calls, same cadence gate.

describe("extractDisplayName", () => {
  it("takes a real name", () => {
    expect(extractDisplayName("National Geographic", "natgeo")).toBe(
      "National Geographic",
    );
  });

  it("trims surrounding whitespace", () => {
    expect(extractDisplayName("  Ryan Vee Thomas  ", "ryanvee")).toBe(
      "Ryan Vee Thomas",
    );
  });

  it("rejects a value that is just the handle echoed back", () => {
    // Both providers do this for accounts that set no real name. Storing it
    // would make displayName look populated while carrying nothing the
    // username column does not already have — which then defeats every
    // "displayName is still null, try to fill it" backfill query.
    expect(extractDisplayName("maria_lifts", "maria_lifts")).toBeNull();
    expect(extractDisplayName("Maria_Lifts", "maria_lifts")).toBeNull();
    expect(extractDisplayName("@maria_lifts", "maria_lifts")).toBeNull();
  });

  it("rejects empty, whitespace-only, and non-string values", () => {
    expect(extractDisplayName("", "x")).toBeNull();
    expect(extractDisplayName("   ", "x")).toBeNull();
    expect(extractDisplayName(undefined, "x")).toBeNull();
    expect(extractDisplayName(null, "x")).toBeNull();
    expect(extractDisplayName(42, "x")).toBeNull();
  });
});

describe("displayName extraction from provider payloads", () => {
  it("Instagram: reads full_name", () => {
    expect(
      extractInstagramProfileSnapshot(
        { username: "natgeo", full_name: "National Geographic" },
        "natgeo",
      )?.displayName,
    ).toBe("National Geographic");
  });

  it("Instagram: null when full_name merely echoes the handle", () => {
    expect(
      extractInstagramProfileSnapshot(
        { username: "natgeo", full_name: "natgeo" },
        "natgeo",
      )?.displayName,
    ).toBeNull();
  });

  it("TikTok: reads userInfo.user.nickname", () => {
    expect(
      extractTikTokProfileSnapshot(tiktokUserInfo(), "taylorswift")?.displayName,
    ).toBe("Taylor Swift");
  });

  it("TikTok: null when nickname is absent", () => {
    const noNick = tiktokUserInfo();
    delete (noNick.userInfo.user as Record<string, unknown>).nickname;
    expect(
      extractTikTokProfileSnapshot(noNick, "taylorswift")?.displayName,
    ).toBeNull();
  });
});

// ─── extractTikTokProfileSnapshot ───────────────────────────────────────────

function tiktokUserInfo(overrides: Record<string, unknown> = {}) {
  return {
    statusCode: 0,
    userInfo: {
      user: {
        uniqueId: "taylorswift",
        nickname: "Taylor Swift",
        avatarLarger: "https://p16.tiktokcdn.com/signed/large.jpg",
        avatarMedium: "https://p16.tiktokcdn.com/signed/medium.jpg",
        avatarThumb: "https://p16.tiktokcdn.com/signed/thumb.jpg",
      },
      stats: { followerCount: 12_345, followingCount: 3, videoCount: 50 },
    },
    ...overrides,
  };
}

describe("extractTikTokProfileSnapshot", () => {
  it("extracts followerCount + avatarLarger from a realistic live payload", () => {
    expect(extractTikTokProfileSnapshot(tiktokUserInfo(), "taylorswift")).toEqual({
      followerCount: 12_345,
      avatarUrl: "https://p16.tiktokcdn.com/signed/large.jpg",
      // REWRITTEN 2026-07-26: `nickname` is TikTok's display name and rides
      // along in the same response — see the IG note above.
      displayName: "Taylor Swift",
    });
  });

  it("falls back to avatarMedium then avatarThumb when avatarLarger is missing", () => {
    const noLarger = tiktokUserInfo();
    delete (noLarger.userInfo.user as Record<string, unknown>).avatarLarger;
    expect(
      extractTikTokProfileSnapshot(noLarger, "taylorswift")?.avatarUrl,
    ).toBe("https://p16.tiktokcdn.com/signed/medium.jpg");
  });

  it("returns null for a non-zero statusCode (user not found)", () => {
    expect(
      extractTikTokProfileSnapshot({ statusCode: 10221 }, "ghost"),
    ).toBeNull();
  });

  it("returns null on a mismatched uniqueId echo", () => {
    expect(
      extractTikTokProfileSnapshot(tiktokUserInfo(), "wronghandle"),
    ).toBeNull();
  });

  it("leaves both fields null when stats/avatar are entirely absent — never 0 or empty string", () => {
    const bare = { statusCode: 0, userInfo: { user: { uniqueId: "bare" } } };
    expect(extractTikTokProfileSnapshot(bare, "bare")).toEqual({
      followerCount: null,
      avatarUrl: null,
      displayName: null,
    });
  });

  it("treats a real 0 follower count as a real value, not absent", () => {
    const zero = tiktokUserInfo({
      userInfo: {
        user: { uniqueId: "taylorswift" },
        stats: { followerCount: 0 },
      },
    });
    expect(extractTikTokProfileSnapshot(zero, "taylorswift")?.followerCount).toBe(0);
  });
});

// ─── fetchInstagramProfileSnapshot / fetchTikTokProfileSnapshot ─────────────

describe("fetchInstagramProfileSnapshot", () => {
  it("returns null (never throws) when fetchLooter2Profile returns null", async () => {
    mocks.fetchLooter2Profile.mockResolvedValueOnce(null);
    expect(await fetchInstagramProfileSnapshot("natgeo", "interactive")).toBeNull();
  });

  it("returns null (never throws) when fetchLooter2Profile throws budget-exhausted", async () => {
    mocks.fetchLooter2Profile.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("bulk", 360, 450),
    );
    await expect(
      fetchInstagramProfileSnapshot("natgeo", "bulk"),
    ).resolves.toBeNull();
  });

  it("extracts a snapshot from a successful fetch", async () => {
    mocks.fetchLooter2Profile.mockResolvedValueOnce({
      username: "natgeo",
      edge_followed_by: { count: 100 },
      profile_pic_url: "https://cdn/avatar.jpg",
    });
    expect(await fetchInstagramProfileSnapshot("natgeo", "interactive")).toEqual({
      followerCount: 100,
      avatarUrl: "https://cdn/avatar.jpg",
      displayName: null,
    });
  });
});

describe("fetchTikTokProfileSnapshot", () => {
  it("returns null without touching the budget gate when RAPIDAPI_KEY is missing", async () => {
    delete process.env.RAPIDAPI_KEY;
    expect(await fetchTikTokProfileSnapshot("taylorswift", "interactive")).toBeNull();
    expect(mocks.ensureTikTokApi23Budget).not.toHaveBeenCalled();
  });

  it("returns null (never throws) when the budget is exhausted", async () => {
    mocks.ensureTikTokApi23Budget.mockRejectedValueOnce(
      new TikTokApi23BudgetExhaustedError("bulk", 360, 450),
    );
    expect(await fetchTikTokProfileSnapshot("taylorswift", "bulk")).toBeNull();
    expect(mocks.axiosGet).not.toHaveBeenCalled();
  });

  it("extracts a snapshot from a successful fetch", async () => {
    mocks.ensureTikTokApi23Budget.mockResolvedValueOnce(undefined);
    mocks.axiosGet.mockResolvedValueOnce({
      data: tiktokUserInfo(),
      headers: {},
    });
    expect(await fetchTikTokProfileSnapshot("taylorswift", "interactive")).toEqual({
      followerCount: 12_345,
      avatarUrl: "https://p16.tiktokcdn.com/signed/large.jpg",
      displayName: "Taylor Swift",
    });
  });

  it("returns null (never throws) on a network failure", async () => {
    mocks.ensureTikTokApi23Budget.mockResolvedValueOnce(undefined);
    mocks.axiosGet.mockRejectedValueOnce(new Error("ECONNRESET"));
    expect(await fetchTikTokProfileSnapshot("taylorswift", "interactive")).toBeNull();
  });
});

// ─── syncPublicCreatorProfile (orchestrator) ────────────────────────────────

describe("syncPublicCreatorProfile", () => {
  const now = new Date("2026-07-24T12:00:00.000Z");

  it("skips entirely when cadence says it's not due — no fetch attempted", async () => {
    const recentlySynced = new Date(now.getTime() - 1000);
    const result = await syncPublicCreatorProfile(
      { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: recentlySynced },
      "interactive",
      now,
    );
    expect(result).toBeNull();
    expect(mocks.fetchLooter2Profile).not.toHaveBeenCalled();
  });

  it("INSTAGRAM: mirrors the avatar and returns followerCount + durable profilePicUrl + profileSyncedAt", async () => {
    mocks.fetchLooter2Profile.mockResolvedValueOnce({
      username: "natgeo",
      edge_followed_by: { count: 500 },
      profile_pic_url: "https://scontent.cdninstagram.com/signed/raw.jpg",
    });

    const result = await syncPublicCreatorProfile(
      { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: null },
      "interactive",
      now,
    );

    expect(mocks.mirrorThumbnailToStorage).toHaveBeenCalledWith(
      "creator-avatar-c1",
      "https://scontent.cdninstagram.com/signed/raw.jpg",
    );
    expect(result).toEqual({
      followerCount: 500,
      profilePicUrl:
        "https://media.rippleugc.com/inspiration/example-videos/creator-avatar-c1.jpg",
      profileSyncedAt: now,
    });
  });

  it("TIKTOK: fetches via tiktok-api23 and mirrors the avatar", async () => {
    mocks.ensureTikTokApi23Budget.mockResolvedValueOnce(undefined);
    mocks.axiosGet.mockResolvedValueOnce({ data: tiktokUserInfo(), headers: {} });

    const result = await syncPublicCreatorProfile(
      { id: "c2", platform: "TIKTOK", username: "taylorswift", profileSyncedAt: null },
      "interactive",
      now,
    );

    expect(result).toEqual({
      followerCount: 12_345,
      profilePicUrl:
        "https://media.rippleugc.com/inspiration/example-videos/creator-avatar-c1.jpg",
      profileSyncedAt: now,
      // REWRITTEN 2026-07-26: displayName now rides the same profile call.
      displayName: "Taylor Swift",
    });
  });

  it("writes displayName into the PublicCreator field payload when the provider has one", async () => {
    mocks.fetchLooter2Profile.mockResolvedValueOnce({
      username: "natgeo",
      full_name: "National Geographic",
      edge_followed_by: { count: 500 },
    });

    const result = await syncPublicCreatorProfile(
      { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: null },
      "interactive",
      now,
    );

    expect(result?.displayName).toBe("National Geographic");
  });

  it("OMITS displayName rather than writing null when the provider has none — a name we already hold is never blanked", async () => {
    // Same contract followerCount/profilePicUrl already follow: the field is
    // absent from the payload, so the surrounding `...(profileFields ?? {})`
    // spread in refreshPublicCreator leaves the column untouched.
    mocks.fetchLooter2Profile.mockResolvedValueOnce({
      username: "natgeo",
      edge_followed_by: { count: 500 },
    });

    const result = await syncPublicCreatorProfile(
      { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: null },
      "interactive",
      now,
    );

    expect(result).not.toBeNull();
    expect(result).not.toHaveProperty("displayName");
  });

  it("does NOT re-mirror an avatar URL that is already durable", async () => {
    mocks.isDurableThumbnailUrl.mockReturnValue(true);
    mocks.fetchLooter2Profile.mockResolvedValueOnce({
      username: "natgeo",
      edge_followed_by: { count: 500 },
      profile_pic_url: "https://media.rippleugc.com/inspiration/example-videos/already.jpg",
    });

    const result = await syncPublicCreatorProfile(
      { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: null },
      "interactive",
      now,
    );

    expect(mocks.mirrorThumbnailToStorage).not.toHaveBeenCalled();
    expect(result?.profilePicUrl).toBe(
      "https://media.rippleugc.com/inspiration/example-videos/already.jpg",
    );
  });

  it("omits profilePicUrl entirely when the mirror does NOT durably land — never a raw expiring URL", async () => {
    mocks.mirrorThumbnailToStorage.mockResolvedValueOnce({
      url: "https://scontent.cdninstagram.com/signed/raw.jpg",
      durable: false,
      reason: "upstream-not-ok",
    });
    mocks.fetchLooter2Profile.mockResolvedValueOnce({
      username: "natgeo",
      edge_followed_by: { count: 500 },
      profile_pic_url: "https://scontent.cdninstagram.com/signed/raw.jpg",
    });

    const result = await syncPublicCreatorProfile(
      { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: null },
      "interactive",
      now,
    );

    expect(result).toEqual({ followerCount: 500, profileSyncedAt: now });
    expect(result).not.toHaveProperty("profilePicUrl");
  });

  // ── THE anti-zero test — this is the one the "write 0 for absent" mutation
  // must fail. ──────────────────────────────────────────────────────────────
  it("omits followerCount entirely when the upstream field is absent — NEVER writes a bogus 0", async () => {
    mocks.fetchLooter2Profile.mockResolvedValueOnce({
      username: "natgeo",
      // no edge_followed_by / follower_count / followers_count at all
      profile_pic_url: "https://scontent.cdninstagram.com/signed/raw.jpg",
    });

    const result = await syncPublicCreatorProfile(
      { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: null },
      "interactive",
      now,
    );

    expect(result).not.toBeNull();
    expect(result).not.toHaveProperty("followerCount");
    expect(result?.followerCount).not.toBe(0);
  });

  it("returns null and does NOT advance profileSyncedAt when the fetch soft-fails", async () => {
    mocks.fetchLooter2Profile.mockResolvedValueOnce(null);
    const result = await syncPublicCreatorProfile(
      { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: null },
      "interactive",
      now,
    );
    expect(result).toBeNull();
  });

  it("skips YOUTUBE/FACEBOOK — no approved profile source, no fetcher invoked", async () => {
    const result = await syncPublicCreatorProfile(
      { id: "c3", platform: "YOUTUBE", username: "mkbhd", profileSyncedAt: null },
      "interactive",
      now,
    );
    expect(result).toBeNull();
    expect(mocks.fetchLooter2Profile).not.toHaveBeenCalled();
    expect(mocks.axiosGet).not.toHaveBeenCalled();
  });

  it("never throws — an unexpected error from the mirror resolves to null", async () => {
    mocks.fetchLooter2Profile.mockResolvedValueOnce({
      username: "natgeo",
      edge_followed_by: { count: 500 },
      profile_pic_url: "https://scontent.cdninstagram.com/signed/raw.jpg",
    });
    mocks.mirrorThumbnailToStorage.mockRejectedValueOnce(new Error("s3 boom"));

    await expect(
      syncPublicCreatorProfile(
        { id: "c1", platform: "INSTAGRAM", username: "natgeo", profileSyncedAt: null },
        "interactive",
        now,
      ),
    ).resolves.toBeNull();
  });
});
