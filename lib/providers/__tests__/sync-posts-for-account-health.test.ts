/**
 * Sync health at the one seam every login sync routes through
 * (syncPostsForAccount, lib/providers/index.ts) and the manual refresh that
 * re-enters it (lib/sync/manual-account-refresh.ts).
 *
 * The prisma fake applies `updateMany` the way Postgres does for these two
 * shapes (a `where` on syncFailingSince: null, and an atomic increment), and
 * yields before each write so concurrent calls interleave.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

type Health = {
  syncOkAt: Date | null;
  syncErrorAt: Date | null;
  syncErrorKind: string | null;
  syncFailingSince: Date | null;
  syncFailCount: number;
};
const mocks = vi.hoisted(() => ({
  syncPosts: vi.fn(),
  row: {} as Record<string, unknown>,
  failWrites: false,
}));

vi.mock("@/lib/providers/registry", () => ({
  getProvider: async () => ({ name: "TIKTOK_DIRECT", syncPosts: mocks.syncPosts }),
  resolveProviderForNewConnection: () => "TIKTOK_DIRECT",
}));
vi.mock("@/lib/providers/platform-support", () => ({
  assertProviderSupportsPlatform: () => undefined,
  providerSupportsPlatform: () => true,
  assignedProvider: () => "TIKTOK_DIRECT",
}));
const updateMany = vi.fn(
  async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    await Promise.resolve();
    if (mocks.failWrites) throw new Error("connection reset");
    if ("syncFailingSince" in where && mocks.row.syncFailingSince !== where.syncFailingSince) return { count: 0 };
    for (const [key, value] of Object.entries(data)) {
      mocks.row[key] =
        value && typeof value === "object" && "increment" in value
          ? (mocks.row[key] as number) + (value as { increment: number }).increment
          : value;
    }
    return { count: 1 };
  },
);
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { updateMany: (a: never) => updateMany(a) } } }));

import { syncPostsForAccount } from "@/lib/providers";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";
import { SyncCancelledBeforeMetrics } from "@/lib/providers/sync-cancellation";
import { classifySyncError } from "@/lib/sync/sync-health";
import { createManualRefreshContext, refreshManualAccount } from "@/lib/sync/manual-account-refresh";

const account = (over: Partial<ConnectedAccount> = {}) =>
  ({
    id: "ca_1",
    platform: "TIKTOK",
    username: "quadri",
    provider: "TIKTOK_DIRECT",
    accessToken: "enc:token",
    disconnectedAt: null,
    ...over,
  }) as ConnectedAccount;
const health = () => mocks.row as unknown as Health;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.failWrites = false;
  mocks.row = { syncOkAt: null, syncErrorAt: null, syncErrorKind: null, syncFailingSince: null, syncFailCount: 0 };
  mocks.syncPosts.mockResolvedValue({ synced: 3, errors: 0 });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.useRealTimers());

describe("syncPostsForAccount records each sync's outcome", () => {
  it("two deferred failures, then a success (acceptance example 1)", async () => {
    vi.useFakeTimers();
    const nov3 = new Date("2026-11-03T07:00:00Z");
    const nov4 = new Date("2026-11-04T07:00:00Z");
    mocks.syncPosts.mockRejectedValue(new PfmFeedRetryDeferred(Date.now() + 60_000));

    vi.setSystemTime(nov3);
    await expect(syncPostsForAccount(account())).rejects.toBeInstanceOf(PfmFeedRetryDeferred);
    vi.setSystemTime(nov4);
    await expect(syncPostsForAccount(account())).rejects.toBeInstanceOf(PfmFeedRetryDeferred);
    expect(health()).toMatchObject({
      syncErrorAt: nov4,
      syncFailingSince: nov3,
      syncFailCount: 2,
      syncErrorKind: "deferred",
      syncOkAt: null,
    });

    const nov5 = new Date("2026-11-05T07:00:00Z");
    vi.setSystemTime(nov5);
    mocks.syncPosts.mockResolvedValue({ synced: 4, errors: 0 });
    await expect(syncPostsForAccount(account())).resolves.toEqual({ synced: 4, errors: 0 });
    expect(health()).toEqual({
      syncOkAt: nov5,
      syncErrorAt: null,
      syncErrorKind: null,
      syncFailingSince: null,
      syncFailCount: 0,
    });
  });

  it("two concurrent failures count 2 (atomic increment)", async () => {
    mocks.syncPosts.mockRejectedValue(new Error("boom"));
    await Promise.allSettled([syncPostsForAccount(account()), syncPostsForAccount(account())]);
    expect(health().syncFailCount).toBe(2);
    expect(health().syncErrorKind).toBe("provider");
    for (const [arg] of updateMany.mock.calls) {
      if ("syncFailCount" in arg.data) expect(arg.data.syncFailCount).toEqual({ increment: 1 });
    }
  });

  it("a failed health write never fails or changes the sync", async () => {
    mocks.failWrites = true;
    await expect(syncPostsForAccount(account())).resolves.toEqual({ synced: 3, errors: 0 });
    const original = new Error("provider down");
    mocks.syncPosts.mockRejectedValueOnce(original);
    await expect(syncPostsForAccount(account())).rejects.toBe(original);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("[sync-health] account=ca_1"));
  });

  it("disconnected and PARTNER (no-rail) rows record nothing", async () => {
    await syncPostsForAccount(account({ disconnectedAt: new Date() }));
    await syncPostsForAccount(account({ provider: "PARTNER", accessToken: "" }));
    expect(mocks.syncPosts).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("a shutdown cancel is not a failure", async () => {
    mocks.syncPosts.mockRejectedValue(new SyncCancelledBeforeMetrics());
    await expect(syncPostsForAccount(account())).rejects.toBeInstanceOf(SyncCancelledBeforeMetrics);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("the health write never carries a token", async () => {
    await syncPostsForAccount(account());
    expect(JSON.stringify(updateMany.mock.calls)).not.toContain("enc:token");
  });
});

describe("classifySyncError", () => {
  it.each([
    [new PfmFeedRetryDeferred(0), "deferred"],
    [Object.assign(new Error("Request failed"), { response: { status: 401 } }), "auth"],
    [Object.assign(new Error("Request failed"), { status: 403 }), "auth"],
    [new Error("TikTok token refresh failed: access token expired"), "auth"],
    [new Error("socket hang up"), "provider"],
    ["a string", "unknown"],
  ])("%s -> %s", (err, kind) => {
    expect(classifySyncError(err)).toBe(kind);
  });
});

describe("refreshManualAccount records each real sync exactly once", () => {
  it("a non-PFM account: one record", async () => {
    await refreshManualAccount(account(), { context: createManualRefreshContext() });
    expect(mocks.syncPosts).toHaveBeenCalledOnce();
    expect(updateMany).toHaveBeenCalledOnce();
    expect(health().syncOkAt).toBeInstanceOf(Date);
  });

  it("through syncPostsForAccount's manualContext branch: still one record", async () => {
    await syncPostsForAccount(account(), { manualContext: createManualRefreshContext() });
    expect(mocks.syncPosts).toHaveBeenCalledOnce();
    expect(updateMany).toHaveBeenCalledOnce();
  });

  it("a PFM account read twice in one request: one drain, one record", async () => {
    const context = createManualRefreshContext();
    const pfm = account({ provider: "POST_FOR_ME" });
    await refreshManualAccount(pfm, { context });
    await refreshManualAccount(pfm, { context });
    expect(mocks.syncPosts).toHaveBeenCalledOnce();
    expect(updateMany).toHaveBeenCalledOnce();
  });
});
