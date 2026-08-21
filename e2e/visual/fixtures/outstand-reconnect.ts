/**
 * Fixture `/api/accounts` payloads for the Outstand-retirement harness
 * surfaces. Plain data; nothing here queries anything.
 *
 * `tokenExpired` is the value the REAL route would compute for each row
 * (app/api/accounts/route.ts → lib/accounts/token-expired.ts): true for the
 * retired OUTSTAND rows because the provider is retired, false for the live
 * POST_FOR_ME row because nothing has been observed to break. The harness
 * feeds the route's OUTPUT, so what renders is what a creator sees.
 */
const BASE = {
  platformUserId: "pu_1",
  tokenExpiresAt: null,
  createdAt: "2026-06-16T00:00:00.000Z",
  tokenExpiresInDays: null,
  cookieLinked: false,
  cookieExpired: false,
  cookieExpiresInDays: null,
  autoWarmup: false,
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
};

/** A creator holding two retired OUTSTAND rows and one healthy live row. */
export const OUTSTAND_ACCOUNTS = [
  {
    ...BASE,
    id: "ca_outstand_tiktok",
    platform: "TIKTOK",
    username: "writingwitheason",
    provider: "OUTSTAND",
    mediaCount: 201,
    tokenExpired: true,
  },
  {
    ...BASE,
    id: "ca_outstand_ig",
    platform: "INSTAGRAM",
    username: "raefc10",
    provider: "OUTSTAND",
    mediaCount: 48,
    tokenExpired: true,
  },
  {
    ...BASE,
    id: "ca_pfm",
    platform: "YOUTUBE",
    username: "ripplehq",
    provider: "POST_FOR_ME",
    mediaCount: 12,
    tokenExpired: false,
  },
];

/** A creator with no Outstand history at all — must see no banner. */
export const HEALTHY_ACCOUNTS = [
  {
    ...BASE,
    id: "ca_pfm_only",
    platform: "INSTAGRAM",
    username: "ripplehq",
    provider: "POST_FOR_ME",
    mediaCount: 87,
    tokenExpired: false,
  },
];
