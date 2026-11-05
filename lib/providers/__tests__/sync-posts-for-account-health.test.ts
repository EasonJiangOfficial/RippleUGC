/**
 * Sync health at the one seam every login sync routes through
 * (syncPostsForAccount, lib/providers/index.ts) and the manual refresh that
 * re-enters it (lib/sync/manual-account-refresh.ts).
 *
 * The prisma fake applies the ok `updateMany` and the one-statement failure
 * `$executeRaw` the way Postgres does (each atomic), and yields before each
 * write so concurrent calls interleave.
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
/** The failure statement's bound values, in order: errorAt, kind, failingSince, id. */
const executeRaw = vi.fn(async (sql: { sql: string; values: unknown[] }) => {
  await Promise.resolve();
  if (mocks.failWrites) throw new Error("connection reset");
  const [errorAt, kind, since, id] = sql.values as [string, string, string, string];
  if (id !== "ca_1") return 0;
  mocks.row.syncErrorAt = new Date(errorAt);
  mocks.row.syncErrorKind = kind;
  mocks.row.syncFailCount = (mocks.row.syncFailCount as number) + 1;
  mocks.row.syncFailingSince ??= new Date(since);
  return 1;
});
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { updateMany: (a: never) => updateMany(a) },
    $executeRaw: (a: never) => executeRaw(a),
  },
}));

import { syncPostsForAccount } from "@/lib/providers";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";
import { SyncCancelledBeforeMetrics } from "@/lib/providers/sync-cancellation";
import { classifySyncError, recordSyncFailure, recordSyncOk, toAccountSyncHealth } from "@/lib/sync/sync-health";
import { SyncRecoveryPaused } from "@/lib/refresh/account-recovery";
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

  it("two concurrent failures count 2 (one atomic statement each)", async () => {
    mocks.syncPosts.mockRejectedValue(new Error("boom"));
    await Promise.allSettled([syncPostsForAccount(account()), syncPostsForAccount(account())]);
    expect(health().syncFailCount).toBe(2);
    expect(health().syncErrorKind).toBe("provider");
    expect(executeRaw).toHaveBeenCalledTimes(2);
    const { sql } = executeRaw.mock.calls[0][0];
    expect(sql).toMatch(/"syncFailCount" = "syncFailCount" \+ 1/);
    expect(sql).toMatch(/"syncFailingSince" = COALESCE\("syncFailingSince", /);
  });

  it("an ok landing mid-failure never leaves failingSince on a healthy row", async () => {
    const t1 = new Date("2026-11-05T01:00:00Z");
    const t2 = new Date("2026-11-05T01:00:01Z");
    await Promise.all([recordSyncFailure("ca_1", "provider", t1), recordSyncOk("ca_1", t2)]);
    // Either order is fine; a half-failed row is not.
    expect(health().syncFailingSince === null).toBe(health().syncFailCount === 0);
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

  it.each([
    ["a shutdown cancel", () => new SyncCancelledBeforeMetrics()],
    ["a recovery pause", () => new SyncRecoveryPaused()],
    ["the row changing under a retry", () => new Error("Account changed during refresh preparation")],
    ["the row changing under recovery", () => new Error("Account changed during recovery")],
  ])("%s is not a failure: nothing recorded", async (_label, make) => {
    const err = make();
    mocks.syncPosts.mockRejectedValue(err);
    await expect(syncPostsForAccount(account())).rejects.toBe(err);
    expect(updateMany).not.toHaveBeenCalled();
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("a skipped sync (the provider never contacted the platform) records nothing", async () => {
    mocks.syncPosts.mockResolvedValue({ synced: 0, errors: 0, skipped: true });
    await expect(syncPostsForAccount(account())).resolves.toEqual({ synced: 0, errors: 0, skipped: true });
    expect(updateMany).not.toHaveBeenCalled();
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("synced 0 with errors is a failure (provider); some synced with errors stays ok", async () => {
    mocks.row.syncFailingSince = null;
    mocks.syncPosts.mockResolvedValueOnce({ synced: 0, errors: 3 });
    await expect(syncPostsForAccount(account())).resolves.toEqual({ synced: 0, errors: 3 });
    expect(health()).toMatchObject({ syncFailCount: 1, syncErrorKind: "provider", syncOkAt: null });
    expect(health().syncFailingSince).toBeInstanceOf(Date);

    mocks.syncPosts.mockResolvedValueOnce({ synced: 5, errors: 1 });
    await syncPostsForAccount(account());
    expect(health()).toMatchObject({ syncFailCount: 0, syncErrorKind: null, syncFailingSince: null });
    expect(health().syncOkAt).toBeInstanceOf(Date);
  });

  it("the health write never carries a token", async () => {
    await syncPostsForAccount(account());
    expect(JSON.stringify(updateMany.mock.calls)).not.toContain("enc:token");
  });
});

describe("toAccountSyncHealth", () => {
  it("lastSyncedAt is the newer of syncOkAt and the newest post refresh", () => {
    const older = new Date("2026-11-01T00:00:00Z");
    const newer = new Date("2026-11-04T00:00:00Z");
    expect(toAccountSyncHealth({ syncOkAt: older }, newer).lastSyncedAt).toBe(newer.toISOString());
    expect(toAccountSyncHealth({ syncOkAt: newer }, older).lastSyncedAt).toBe(newer.toISOString());
    expect(toAccountSyncHealth({ syncOkAt: null }, null).lastSyncedAt).toBeNull();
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
