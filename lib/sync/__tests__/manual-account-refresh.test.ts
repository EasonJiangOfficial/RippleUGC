import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  accountFindMany: vi.fn(),
  accountFindFirst: vi.fn(),
  accountFindUnique: vi.fn(),
  accountUpdate: vi.fn(),
  campaignFindFirst: vi.fn(),
  postFindMany: vi.fn(),
  postFindUnique: vi.fn(),
  postUpdate: vi.fn(),
  queryRaw: vi.fn(),
  sync: vi.fn(),
  refreshPublic: vi.fn(),
  persistPublic: vi.fn(),
  createScraper: vi.fn(),
  resolvePublic: vi.fn(),
  snapshot: vi.fn(),
  refreshFacebook: vi.fn(),
  analyticsLink: vi.fn(),
  analyticsEnabled: false,
}));

vi.mock("@/lib/prisma", () => {
  const tx = {
    connectedAccount: {
      findMany: mocks.accountFindMany,
      findUnique: mocks.accountFindUnique,
      update: mocks.accountUpdate,
    },
    platformPost: {
      findMany: mocks.postFindMany,
      findUnique: mocks.postFindUnique,
      update: mocks.postUpdate,
    },
    $queryRaw: mocks.queryRaw,
  };
  return {
    prisma: {
      get analyticsAccountLink() { return mocks.analyticsEnabled ? { findUnique: mocks.analyticsLink } : undefined; },
      connectedAccount: { findMany: mocks.accountFindMany, findFirst: mocks.accountFindFirst },
      campaign: { findFirst: mocks.campaignFindFirst },
      platformPost: { findMany: mocks.postFindMany },
      $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});
vi.mock("@/lib/providers", () => ({
  syncPostsForAccount: (...args: unknown[]) => mocks.sync(...args),
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: vi.fn().mockResolvedValue({ viewFreezeDays: 30 }),
}));
vi.mock("@/lib/scrape/boosted-public-feed", () => ({
  createBoostedFeedScraper: (...args: unknown[]) => mocks.createScraper(...args),
}));
vi.mock("@/lib/sync/boosted-feed-refresh", () => ({
  readBoostedFeedSyncState: (value: unknown) => value,
  refreshBoostedFeedAccount: (...args: unknown[]) => mocks.refreshPublic(...args),
  persistBoostedFeedPage: (...args: unknown[]) => mocks.persistPublic(...args),
}));
vi.mock("@/lib/sync/boosted-facebook-refresh", () => ({ refreshBoostedFacebookAccount: (...args: unknown[]) => mocks.refreshFacebook(...args) }));
vi.mock("@/lib/analytics/view-snapshots", () => ({
  appendViewSnapshot: (...args: unknown[]) => mocks.snapshot(...args),
}));

import {
  createManualRefreshContext,
  refreshManualAccount,
} from "@/lib/sync/manual-account-refresh";
import { findPfmBoostedCounterpart } from "@/lib/sync/pfm-boosted-bridge";

it.each(["123456789", "opaque-page-token"])('does not equate Facebook public id %s with a PFM identity', async nativeId => {
  expect(await findPfmBoostedCounterpart(account(), nativeId, "FACEBOOK")).toBeNull();
  expect(mocks.accountFindMany).not.toHaveBeenCalled();
});

function account(patch: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "boosted",
    userId: "owner",
    campaignId: "campaign",
    platform: "INSTAGRAM",
    platformUserId: "partner:swello:1",
    username: "creator",
    accessToken: "",
    refreshToken: null,
    tokenExpiresAt: null,
    provider: "PARTNER",
    providerAccountId: "1",
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageId: null,
    fbPageName: null,
    pageAccessToken: null,
    browserCookies: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    proxyUrl: null,
    fingerprintSeed: null,
    disconnectedAt: null,
    needsReauthAt: null,
    providerPlatformSlug: null,
    boostedScanCompletedAt: null,
    boostedFacebookSyncState: null,
    boostedFeedSyncState: null,
    boostedFacebookCrosspost: null,
    createdAt: new Date("2026-09-01"),
    updatedAt: new Date("2026-09-01"),
    ...patch,
  } as ConnectedAccount;
}

const pfm = (patch: Partial<ConnectedAccount> = {}) =>
  account({
    id: "pfm",
    campaignId: "other-campaign",
    platformUserId: "native-ig",
    accessToken: "ciphertext",
    provider: "POST_FOR_ME",
    providerAccountId: "sa_1",
    ...patch,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sync.mockResolvedValue({ synced: 3, errors: 0 });
  mocks.analyticsLink.mockResolvedValue(null);
  mocks.analyticsEnabled = false;
  mocks.refreshFacebook.mockResolvedValue({ discovered: 0, updated: 0, errors: 0, status: "ok" });
  mocks.resolvePublic.mockResolvedValue("native-ig");
  mocks.createScraper.mockImplementation((platform: string) => ({
    platform,
    resolve: (...args: unknown[]) => mocks.resolvePublic(...args),
    posts: vi.fn(),
  }));
  mocks.refreshPublic.mockResolvedValue({
    pages: 1,
    discovered: 2,
    updated: 1,
    errors: 0,
    requests: 2,
    skipped: false,
    status: "ok",
  });
  mocks.persistPublic.mockResolvedValue({
    saved: true, discovered: 1, updated: 0,
  });
  mocks.campaignFindFirst.mockResolvedValue({ viewFreezeDays: 14 });
  mocks.accountFindMany.mockResolvedValue([]);
  mocks.accountFindFirst.mockResolvedValue({ id: "pfm" });
  mocks.accountFindUnique.mockResolvedValue({
    userId: "owner", platform: "INSTAGRAM", username: "creator",
    campaignId: "campaign", provider: "PARTNER", accessToken: "",
    disconnectedAt: null, boostedFeedSyncState: null,
    campaign: { fulfilment: "BOOSTED", archivedAt: null },
  });
  mocks.postFindMany.mockResolvedValue([]);
  mocks.postFindUnique.mockResolvedValue({
    viewsFrozen: false, viewsSyncedAt: null, viewCount: 10, likeCount: 2,
    commentCount: 1, shareCount: 0, savedCount: 0,
  });
});

// SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
// the board for everyone, swello is disconinuiign services". A PARTNER (boosted)
// account is no longer routed to the boosted public-feed or Facebook refreshers:
// it is a no-op skip, never an error. The API-rail path is unchanged.
describe("refreshManualAccount", () => {
  it("skips a PARTNER account as unsupported with no provider, scraper or Facebook call", async () => {
    const result = await refreshManualAccount(account({ boostedFacebookScrapeUrl: "https://facebook.com/page" } as Partial<ConnectedAccount>));

    expect(result).toEqual({ synced: 0, errors: 0, source: "unsupported" });
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.createScraper).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).not.toHaveBeenCalled();
    expect(mocks.refreshFacebook).not.toHaveBeenCalled();
    expect(mocks.campaignFindFirst).not.toHaveBeenCalled();
  });

  it("deduplicates a PFM feed drain across one shared manual refresh", async () => {
    const normal = pfm();
    const context = createManualRefreshContext();

    const first = await refreshManualAccount(normal, { context });
    const second = await refreshManualAccount(normal, { context });

    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(first.source).toBe("provider");
    expect(second.source).toBe("provider-reuse");
  });

  it("does not call any provider for a disconnected row", async () => {
    const disconnected = await refreshManualAccount(pfm({ disconnectedAt: new Date() }));

    expect(disconnected).toEqual({ synced: 0, errors: 0, source: "unsupported" });
    expect(mocks.sync).not.toHaveBeenCalled();
  });
});
