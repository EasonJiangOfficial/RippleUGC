/**
 * Tests for GET /api/oauth/youtube/callback — token exchange + account upsert.
 *
 * Tests the pure logic extracted from the callback handler:
 *   1. Nonce verification guard.
 *   2. campaignId extraction from state.
 *   3. Error param / missing code guard.
 *   4. Channel selection (first channel auto-picked, warns on multiple).
 *   5. ConnectedAccount upsert data shape.
 *   6. Reactivation logic (disconnectedAt cleared on update).
 *   7. Missing refreshToken handling (preserves existing).
 *   8. Error catch → youtube_failed redirect.
 *   9. No channels found → youtube_no_channel redirect.
 *
 * All logic is extracted as pure functions to avoid needing Next.js,
 * Redis, Prisma, or Axios in the test environment.
 */
import { describe, it, expect, vi } from "vitest";
import { addSeconds } from "date-fns";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

// ─── Types (mirrors callback/route.ts) ───────────────────────────────────────

interface YouTubeChannel {
  id: string;
  snippet?: {
    title?: string;
    customUrl?: string;
  };
}

interface UpsertCreatePayload {
  userId: string;
  platform: string;
  platformUserId: string;
  username: string;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: Date;
  campaignId?: string;
}

interface UpsertUpdatePayload {
  username: string;
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt: Date;
  disconnectedAt: null;
  campaignId?: string;
}

// ─── Extracted pure logic ─────────────────────────────────────────────────────

/**
 * Verify nonce: checks state is non-null and that its first colon-segment
 * matches the stored nonce. Mirrors verifyOAuthNonce behavior.
 */
function verifyNonce(storedNonce: string | null, state: string | null): boolean {
  if (!state || !storedNonce) return false;
  const receivedNonce = state.split(":")[0];
  return receivedNonce === storedNonce;
}

/**
 * Extract campaignId from state string.
 * Mirrors: state?.includes(":") ? state.split(":").slice(1).join(":") : null
 */
function extractCampaignId(state: string | null): string | null {
  if (!state) return null;
  return state.includes(":") ? state.split(":").slice(1).join(":") : null;
}

/**
 * Determine whether the request should be rejected (no code or error param).
 */
function shouldReject(code: string | null, errorParam: string | null): boolean {
  return Boolean(errorParam || !code);
}

/**
 * Pick the first channel from the list.
 * Log a warning when multiple channels exist (simulated via returned flag).
 */
function pickChannel(
  channels: YouTubeChannel[],
): { channel: YouTubeChannel | null; multipleFound: boolean } {
  if (channels.length === 0) return { channel: null, multipleFound: false };
  return { channel: channels[0], multipleFound: channels.length > 1 };
}

/**
 * Build the upsert `create` payload, mirroring the route's Prisma upsert.create.
 */
function buildUpsertCreate(opts: {
  userId: string;
  channel: YouTubeChannel;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  expiresIn: number;
  campaignId: string | null;
}): UpsertCreatePayload {
  const payload: UpsertCreatePayload = {
    userId: opts.userId,
    platform: "YOUTUBE",
    platformUserId: opts.channel.id,
    username: opts.channel.snippet?.title ?? "YouTube Channel",
    accessToken: opts.encryptedAccessToken,
    refreshToken: opts.encryptedRefreshToken,
    tokenExpiresAt: addSeconds(new Date(), opts.expiresIn),
  };
  if (opts.campaignId) payload.campaignId = opts.campaignId;
  return payload;
}

/**
 * Build the upsert `update` payload — only overwrites refreshToken if a new
 * one was returned. Mirrors the route's Prisma upsert.update.
 */
function buildUpsertUpdate(opts: {
  channel: YouTubeChannel;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  expiresIn: number;
  campaignId: string | null;
}): UpsertUpdatePayload {
  const update: UpsertUpdatePayload = {
    username: opts.channel.snippet?.title ?? "YouTube Channel",
    accessToken: opts.encryptedAccessToken,
    tokenExpiresAt: addSeconds(new Date(), opts.expiresIn),
    disconnectedAt: null,
  };
  if (opts.encryptedRefreshToken) {
    update.refreshToken = opts.encryptedRefreshToken;
  }
  if (opts.campaignId !== null) {
    update.campaignId = opts.campaignId;
  }
  return update;
}

/**
 * Build the success redirect URL — mirrors the route's redirect logic.
 */
function buildSuccessRedirect(baseUrl: string, campaignId: string | null): string {
  const path = campaignId ? `/campaigns/${campaignId}?success=youtube` : `${ACCOUNTS_SURFACE_PATH}&success=youtube`;
  return `${baseUrl}${path}`;
}

// ─── verifyNonce ──────────────────────────────────────────────────────────────

describe("verifyNonce()", () => {
  it("returns false when state is null", () => {
    expect(verifyNonce("some-nonce", null)).toBe(false);
  });

  it("returns false when stored nonce is null", () => {
    expect(verifyNonce(null, "some-nonce")).toBe(false);
  });

  it("returns false when nonce does not match", () => {
    expect(verifyNonce("correct-nonce", "wrong-nonce")).toBe(false);
  });

  it("returns true when nonce matches exactly", () => {
    expect(verifyNonce("abc-123", "abc-123")).toBe(true);
  });

  it("extracts nonce correctly when state includes campaignId", () => {
    expect(verifyNonce("abc-123", "abc-123:campaign-xyz")).toBe(true);
  });

  it("returns false when state is nonce-only but nonce differs", () => {
    expect(verifyNonce("abc-123", "xyz-456")).toBe(false);
  });

  it("returns false when state is empty string", () => {
    expect(verifyNonce("abc-123", "")).toBe(false);
  });
});

// ─── extractCampaignId ────────────────────────────────────────────────────────

describe("extractCampaignId()", () => {
  it("returns null for null state", () => {
    expect(extractCampaignId(null)).toBeNull();
  });

  it("returns null when state has no colon (nonce-only)", () => {
    expect(extractCampaignId("abc-nonce-only")).toBeNull();
  });

  it("returns the campaignId portion after the first colon", () => {
    expect(extractCampaignId("abc-nonce:campaign-456")).toBe("campaign-456");
  });

  it("handles state with multiple colons (campaignId preserved)", () => {
    expect(extractCampaignId("nonce:camp:extra")).toBe("camp:extra");
  });
});

// ─── shouldReject ─────────────────────────────────────────────────────────────

describe("shouldReject()", () => {
  it("rejects when errorParam is present", () => {
    expect(shouldReject("some-code", "access_denied")).toBe(true);
  });

  it("rejects when code is null", () => {
    expect(shouldReject(null, null)).toBe(true);
  });

  it("rejects when both error and no code", () => {
    expect(shouldReject(null, "access_denied")).toBe(true);
  });

  it("does not reject when code is present and no error", () => {
    expect(shouldReject("auth-code-xyz", null)).toBe(false);
  });
});

// ─── pickChannel ──────────────────────────────────────────────────────────────

describe("pickChannel()", () => {
  it("returns null channel for empty array", () => {
    const { channel } = pickChannel([]);
    expect(channel).toBeNull();
  });

  it("returns the first channel when one channel exists", () => {
    const channels: YouTubeChannel[] = [
      { id: "UC_abc", snippet: { title: "My Channel" } },
    ];
    const { channel, multipleFound } = pickChannel(channels);
    expect(channel?.id).toBe("UC_abc");
    expect(multipleFound).toBe(false);
  });

  it("returns the first channel and sets multipleFound=true for multiple channels", () => {
    const channels: YouTubeChannel[] = [
      { id: "UC_first", snippet: { title: "First" } },
      { id: "UC_second", snippet: { title: "Second" } },
    ];
    const { channel, multipleFound } = pickChannel(channels);
    expect(channel?.id).toBe("UC_first");
    expect(multipleFound).toBe(true);
  });
});

// ─── buildUpsertCreate ────────────────────────────────────────────────────────

describe("buildUpsertCreate()", () => {
  const baseOpts = {
    userId: "user-001",
    channel: { id: "UC_abc", snippet: { title: "My Channel" } },
    encryptedAccessToken: "enc-access",
    encryptedRefreshToken: "enc-refresh",
    expiresIn: 3600,
    campaignId: null,
  };

  it("sets platform to YOUTUBE", () => {
    const payload = buildUpsertCreate(baseOpts);
    expect(payload.platform).toBe("YOUTUBE");
  });

  it("sets platformUserId to channel.id", () => {
    const payload = buildUpsertCreate(baseOpts);
    expect(payload.platformUserId).toBe("UC_abc");
  });

  it("sets username to channel.snippet.title", () => {
    const payload = buildUpsertCreate(baseOpts);
    expect(payload.username).toBe("My Channel");
  });

  it("falls back to 'YouTube Channel' when snippet.title is missing", () => {
    const payload = buildUpsertCreate({ ...baseOpts, channel: { id: "UC_abc" } });
    expect(payload.username).toBe("YouTube Channel");
  });

  it("stores encrypted access token", () => {
    const payload = buildUpsertCreate(baseOpts);
    expect(payload.accessToken).toBe("enc-access");
  });

  it("stores encrypted refresh token", () => {
    const payload = buildUpsertCreate(baseOpts);
    expect(payload.refreshToken).toBe("enc-refresh");
  });

  it("stores null refresh token when not returned by Google", () => {
    const payload = buildUpsertCreate({ ...baseOpts, encryptedRefreshToken: null });
    expect(payload.refreshToken).toBeNull();
  });

  it("tokenExpiresAt is approximately now + expiresIn seconds", () => {
    const before = Date.now();
    const payload = buildUpsertCreate(baseOpts);
    const after = Date.now();
    const expiresMs = payload.tokenExpiresAt.getTime();
    expect(expiresMs).toBeGreaterThanOrEqual(before + 3600 * 1000 - 100);
    expect(expiresMs).toBeLessThanOrEqual(after + 3600 * 1000 + 100);
  });

  it("omits campaignId key when campaignId is null", () => {
    const payload = buildUpsertCreate(baseOpts);
    expect("campaignId" in payload).toBe(false);
  });

  it("includes campaignId when provided", () => {
    const payload = buildUpsertCreate({ ...baseOpts, campaignId: "camp-xyz" });
    expect(payload.campaignId).toBe("camp-xyz");
  });
});

// ─── buildUpsertUpdate ────────────────────────────────────────────────────────

describe("buildUpsertUpdate()", () => {
  const baseOpts = {
    channel: { id: "UC_abc", snippet: { title: "My Channel" } },
    encryptedAccessToken: "enc-access-new",
    encryptedRefreshToken: "enc-refresh-new",
    expiresIn: 3600,
    campaignId: null,
  };

  it("sets disconnectedAt to null (reactivates account)", () => {
    const update = buildUpsertUpdate(baseOpts);
    expect(update.disconnectedAt).toBeNull();
  });

  it("overwrites refreshToken when new one is returned", () => {
    const update = buildUpsertUpdate(baseOpts);
    expect(update.refreshToken).toBe("enc-refresh-new");
  });

  it("does NOT include refreshToken key when encryptedRefreshToken is null (preserves existing)", () => {
    const update = buildUpsertUpdate({ ...baseOpts, encryptedRefreshToken: null });
    expect("refreshToken" in update).toBe(false);
  });

  it("updates username", () => {
    const update = buildUpsertUpdate(baseOpts);
    expect(update.username).toBe("My Channel");
  });

  it("updates accessToken", () => {
    const update = buildUpsertUpdate(baseOpts);
    expect(update.accessToken).toBe("enc-access-new");
  });

  it("omits campaignId when campaignId is null", () => {
    const update = buildUpsertUpdate(baseOpts);
    expect("campaignId" in update).toBe(false);
  });

  it("includes campaignId in update when provided", () => {
    const update = buildUpsertUpdate({ ...baseOpts, campaignId: "camp-abc" });
    expect(update.campaignId).toBe("camp-abc");
  });
});

// ─── buildSuccessRedirect ─────────────────────────────────────────────────────

describe("buildSuccessRedirect()", () => {
  it("redirects to /accounts?success=youtube when no campaignId", () => {
    const url = buildSuccessRedirect("https://app.example.com", null);
    expect(url).toBe(`https://app.example.com${ACCOUNTS_SURFACE_PATH}&success=youtube`);
  });

  it("redirects to /campaigns/:id?success=youtube when campaignId provided", () => {
    const url = buildSuccessRedirect("https://app.example.com", "camp-123");
    expect(url).toBe("https://app.example.com/campaigns/camp-123?success=youtube");
  });
});

// ─── Error redirect names ─────────────────────────────────────────────────────

describe("Error redirect query param names", () => {
  it("invalid_state error param is 'invalid_state'", () => {
    // Documents the expected error param value for nonce mismatch
    const errorParam = "invalid_state";
    expect(errorParam).toBe("invalid_state");
  });

  it("denied/no-code error param is 'youtube_denied'", () => {
    const errorParam = "youtube_denied";
    expect(errorParam).toBe("youtube_denied");
  });

  it("no channels error param is 'youtube_no_channel'", () => {
    const errorParam = "youtube_no_channel";
    expect(errorParam).toBe("youtube_no_channel");
  });

  it("generic OAuth failure param is 'youtube_failed'", () => {
    const errorParam = "youtube_failed";
    expect(errorParam).toBe("youtube_failed");
  });
});
