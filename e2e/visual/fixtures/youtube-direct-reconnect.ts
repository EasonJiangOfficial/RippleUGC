/**
 * Fixture `/api/accounts` payload for the YouTube direct-reconnect harness.
 * Plain data; nothing here queries anything.
 *
 * `needsYouTubeDirectReconnect` is the value the REAL route would compute with
 * YOUTUBE_DIRECT_ROLLOUT on (app/api/accounts/route.ts →
 * lib/accounts/youtube-direct-prompt.ts): true for the Post for Me channel that
 * hit the shared limit, false for the one already converted to YOUTUBE_DIRECT.
 */
const BASE = {
  platformUserId: "UCaaaaaaaaaaaaaaaaaaaaaa",
  tokenExpiresAt: null,
  createdAt: "2026-09-16T00:00:00.000Z",
  tokenExpiresInDays: null,
  cookieLinked: false,
  cookieExpired: false,
  cookieExpiresInDays: null,
  hasProxy: false,
  campaignId: null,
  campaign: null,
  displayName: null,
  profilePictureUrl: null,
  followersCount: 0,
  followsCount: 0,
  biography: null,
  website: null,
  profileSyncedAt: null,
  fbPageName: null,
  tokenExpired: false,
  needsTikTokBusinessReconnect: false,
};

export const YOUTUBE_DIRECT_PROMPT_ACCOUNTS = [
  {
    ...BASE,
    id: "ca_yt_shared",
    platform: "YOUTUBE",
    username: "Northside Kitchen",
    provider: "POST_FOR_ME",
    mediaCount: 64,
    needsYouTubeDirectReconnect: true,
  },
  {
    ...BASE,
    id: "ca_yt_direct",
    platformUserId: "UCbbbbbbbbbbbbbbbbbbbbbb",
    platform: "YOUTUBE",
    username: "Ripple HQ",
    provider: "YOUTUBE_DIRECT",
    mediaCount: 12,
    needsYouTubeDirectReconnect: false,
  },
];
