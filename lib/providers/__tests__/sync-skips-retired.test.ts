/**
 * A retired account is never swept.
 *
 * The Instagram half of the 2026-08-20 report: the card read "Needs Reconnect"
 * while a bar under it counted "Syncing posts… 191 so far". Every SCHEDULED
 * sweep already filtered `disconnectedAt: null`; the interactive entry points
 * did not, and neither did the seam they all share.
 *
 * Both guards are asserted at the seam, not per caller — that is the point of
 * putting them there.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mockSyncPosts = vi.fn();
vi.mock("@/lib/providers/registry", () => ({
  getProvider: async () => ({ name: "OUTSTAND", syncPosts: mockSyncPosts }),
  resolveProviderForNewConnection: () => "OUTSTAND",
}));

const mockAccountUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { update: (...a: unknown[]) => mockAccountUpdate(...a) } },
}));

const mockFetchInstagram = vi.fn();
vi.mock("@/lib/scrape/looter2", () => ({
  fetchLooter2Profile: (...a: unknown[]) => mockFetchInstagram(...a),
}));

import { syncPostsForAccount } from "@/lib/providers";
import { syncFollowerCount } from "@/lib/sync/follower-sync";

const account = (over: Partial<ConnectedAccount> = {}) =>
  ({
    id: "ca_1",
    platform: "INSTAGRAM",
    username: "ftc.develops",
    provider: "OUTSTAND",
    // An API-rail account by definition: `getProviderForAccount` asserts the
    // rail BEFORE it casts the provider name (lib/connected-account/rails.ts),
    // so a token-less row is a boosted/partner handle and never reaches a
    // provider at all. These cases are about the RETIREMENT filter, so the
    // fixture has to be a real credentialed account.
    accessToken: "enc:token",
    disconnectedAt: null,
    ...over,
  }) as ConnectedAccount;

beforeEach(() => {
  vi.clearAllMocks();
  mockSyncPosts.mockResolvedValue({ synced: 191, errors: 0 });
});

describe("syncPostsForAccount", () => {
  it("does not sweep a retired account", async () => {
    const result = await syncPostsForAccount(
      account({ disconnectedAt: new Date("2026-08-20") }),
    );
    expect(mockSyncPosts).not.toHaveBeenCalled();
    expect(result).toEqual({ synced: 0, errors: 0 });
  });

  it("still sweeps a live account", async () => {
    const result = await syncPostsForAccount(account());
    expect(mockSyncPosts).toHaveBeenCalledOnce();
    expect(result.synced).toBe(191);
  });

  it("still sweeps an account that only needs a reconnect", async () => {
    // Its posts are live and their views still drive earnings — freezing the
    // view sync on a stale credential would quietly under-pay the creator.
    await syncPostsForAccount(account({ needsReauthAt: new Date() }));
    expect(mockSyncPosts).toHaveBeenCalledOnce();
  });
});

describe("syncFollowerCount", () => {
  it("spends no scrape call on a retired account", async () => {
    const written = await syncFollowerCount({
      id: "ca_1",
      platform: "INSTAGRAM",
      username: "ftc.develops",
      disconnectedAt: new Date("2026-08-20"),
    });
    expect(written).toBeNull();
    expect(mockFetchInstagram).not.toHaveBeenCalled();
    expect(mockAccountUpdate).not.toHaveBeenCalled();
  });
});
