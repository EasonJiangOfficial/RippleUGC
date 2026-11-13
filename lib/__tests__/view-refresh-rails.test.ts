/**
 * VIEW REFRESH ACROSS THE TWO RAILS — boosted, normal, and a deal holding both.
 *
 * A boosted (partner-managed) handle is a `ConnectedAccount` with NO token at
 * all, because a human partner posts it by hand from a phone. Ripple can never
 * fetch its metrics through a platform API, so it is refreshed on its own rail
 * by `worker/partner-analytics-refresh.ts`, joining on the post link a staff
 * member pastes into the handoff Sheet.
 *
 * Before this suite, every view-refresh caller ran a boosted handle straight
 * into `syncPostsForAccount`, which threw `NoApiRailError` — and each caller
 * turned that throw into a counted error string / a `console.error`. So a
 * boosted handle looked like a BROKEN ACCOUNT on the very surfaces the owner
 * checks after a refresh, and on a MIXED deal that noise sat beside normal-rail
 * accounts that had synced perfectly.
 *
 * "Not published yet" and "not ours to fetch" are not failures. This suite pins
 * that at the one seam every refresh entry point shares
 * (`lib/providers/index.ts#syncPostsForAccount`) and at the roster sweep that
 * the payday cron, `POST /api/brand/refresh` and `POST /api/community/refresh`
 * all run (`lib/brand-roster-sync.ts#syncBrandRoster`).
 *
 * Sibling coverage, deliberately NOT duplicated here:
 *   - never write 0 / never lower a stored count on a miss, 5xx or unknown
 *     handle → `worker/__tests__/partner-analytics-refresh.test.ts`
 *   - a boosted post whose post_link is not pasted yet mints nothing and is
 *     reported informationally → `lib/sheets/__tests__/handoff-writeback.test.ts`
 *   - the publish edges still REFUSE a token-less account →
 *     `lib/__tests__/api-rail-guard.test.ts`
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mockSyncPosts = vi.fn();
vi.mock("@/lib/providers/registry", () => ({
  getProvider: async () => ({ name: "POST_FOR_ME", syncPosts: mockSyncPosts }),
  resolveProviderForNewConnection: () => "POST_FOR_ME",
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandMembership: { findMany: vi.fn(async () => []) },
    connectedAccount: { findMany: vi.fn(async () => []), update: vi.fn() },
  },
}));

vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: async () => ({ viewFreezeDays: 30 }),
}));

const mockEnsureFresh = vi.fn(async (a: ConnectedAccount) => a);
vi.mock("@/lib/token-refresh", () => ({
  ensureFreshAccountToken: (a: ConnectedAccount) => mockEnsureFresh(a),
}));

const mockFollowerSync = vi.fn(async () => null);
vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: (...a: unknown[]) => mockFollowerSync(...(a as [])),
}));

vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(async () => undefined),
}));

const mockQueueAdd = vi.fn(async () => undefined);
vi.mock("@/lib/queue", () => ({
  matchJobId: (id: string) => `match-user-${id}-${Math.floor(Date.now() / 60_000)}`,
  matchQueue: { add: (...a: unknown[]) => mockQueueAdd(...(a as [])) },
}));

const mockPublicRefresh = vi.fn();
vi.mock("@/lib/sync/public-handle-refresh", () => ({
  refreshOnePublicHandleAccount: (...args: unknown[]) => mockPublicRefresh(...args),
}));

import { syncPostsForAccount } from "@/lib/providers";
import { syncBrandRoster } from "@/lib/brand-roster-sync";

/** A creator's own OAuth account: it has a token, so it has an API rail. */
const normalAccount = (over: Partial<ConnectedAccount> = {}) =>
  ({
    id: "ca_normal",
    userId: "user_1",
    platform: "INSTAGRAM",
    username: "creator.handle",
    provider: "POST_FOR_ME",
    accessToken: "enc:a-real-token",
    tokenExpiresAt: null,
    disconnectedAt: null,
    ...over,
  }) as ConnectedAccount;

/**
 * An admin-set boosted handle: `provider: "PARTNER"` with an EMPTY token.
 * `upsertPartnerHandleAccount` is the only writer of this shape.
 */
const boostedAccount = (over: Partial<ConnectedAccount> = {}) =>
  ({
    id: "ca_boosted",
    userId: "user_1",
    platform: "TIKTOK",
    username: "partner.handle",
    provider: "PARTNER",
    accessToken: "",
    tokenExpiresAt: null,
    disconnectedAt: null,
    ...over,
  }) as ConnectedAccount;

beforeEach(() => {
  vi.clearAllMocks();
  mockSyncPosts.mockResolvedValue({ synced: 4, errors: 0 });
  mockEnsureFresh.mockImplementation(async (a: ConnectedAccount) => a);
});

describe("the shared seam — syncPostsForAccount", () => {
  it("a boosted handle is a no-op, not a throw, and touches no provider", async () => {
    const result = await syncPostsForAccount(boostedAccount());
    expect(result).toEqual({ synced: 0, errors: 0 });
    expect(mockSyncPosts).not.toHaveBeenCalled();
  });

  it("a whitespace-only token counts as boosted, not as a usable credential", async () => {
    const result = await syncPostsForAccount(
      boostedAccount({ accessToken: "   ", provider: "POST_FOR_ME" }),
    );
    expect(result).toEqual({ synced: 0, errors: 0 });
    expect(mockSyncPosts).not.toHaveBeenCalled();
  });

  it("positive control — a tokened account still reaches the provider", async () => {
    const account = normalAccount();
    const result = await syncPostsForAccount(account, { viewFreezeDays: 30 });
    expect(result).toEqual({ synced: 4, errors: 0 });
    expect(mockSyncPosts).toHaveBeenCalledWith(account, { viewFreezeDays: 30 });
  });
});

describe("syncBrandRoster — one deal, whichever rails it holds", () => {
  it("uses one cutoff for all connected and tracking accounts in a community refresh", async () => {
    const login = normalAccount();
    const tracking = boostedAccount({ id: "ca_public", userId: "user_2", provider: "PUBLIC_HANDLE" });
    mockPublicRefresh.mockResolvedValue({ outcome: "ok", discovered: 2, updated: 1 });
    const orgRefreshAt = new Date("2026-10-22T06:00:00Z");

    const res = await syncBrandRoster("community_1", {
      accounts: [login, tracking],
      manual: true,
      orgRefreshAt,
      includeTrackingOnly: true,
    });

    expect(mockSyncPosts).toHaveBeenCalledOnce();
    expect(mockSyncPosts).toHaveBeenCalledWith(login, expect.objectContaining({ orgRefreshAt, viewFreezeDays: 30 }));
    expect(mockPublicRefresh).toHaveBeenCalledWith(tracking.id, { mode: "manual", source: "community-refresh", orgRefreshAt });
    expect(res).toMatchObject({ synced: 7, accountsSynced: 2, creatorsAffected: 2, syncErrors: [] });
  });

  it("a NORMAL-only deal syncs every account and reports no errors", async () => {
    const accounts = [
      normalAccount({ id: "ca_n1" }),
      normalAccount({ id: "ca_n2", platform: "TIKTOK" }),
    ];
    const res = await syncBrandRoster("brand_1", { accounts });
    expect(mockSyncPosts).toHaveBeenCalledTimes(2);
    expect(res.synced).toBe(8);
    expect(res.syncErrors).toEqual([]);
  });

  it("a BOOSTED-only deal reports NO error — its posts refresh on the partner rail", async () => {
    const accounts = [
      boostedAccount({ id: "ca_b1" }),
      boostedAccount({ id: "ca_b2", platform: "INSTAGRAM" }),
    ];
    const res = await syncBrandRoster("brand_1", { accounts });
    expect(mockSyncPosts).not.toHaveBeenCalled();
    expect(res.synced).toBe(0);
    // The whole point: zero synced is NOT zero-with-a-complaint. A creator
    // cannot reconnect a handle they do not own, so an error naming one is
    // advice that is impossible to follow.
    expect(res.syncErrors).toEqual([]);
    expect(res.accountsSynced).toBe(2);
  });

  it("a MIXED deal refreshes the normal rail and leaves the boosted rail alone", async () => {
    const normal = normalAccount({ id: "ca_n1" });
    const boosted = boostedAccount({ id: "ca_b1" });
    const res = await syncBrandRoster("brand_1", {
      // Boosted FIRST — a rail failure must never stop the accounts behind it.
      accounts: [boosted, normal],
    });
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
    expect(mockSyncPosts).toHaveBeenCalledWith(normal, { viewFreezeDays: 30 });
    expect(res.synced).toBe(4);
    expect(res.syncErrors).toEqual([]);
    // The normal rail's creator still gets cross-platform matching enqueued.
    expect(mockQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("a REAL normal-rail failure is still reported, and still does not stop the rest", async () => {
    mockSyncPosts
      .mockRejectedValueOnce(new Error("Instagram token is invalid"))
      .mockResolvedValueOnce({ synced: 4, errors: 0 });
    const res = await syncBrandRoster("brand_1", {
      accounts: [
        normalAccount({ id: "ca_n1" }),
        boostedAccount({ id: "ca_b1" }),
        normalAccount({ id: "ca_n2", platform: "TIKTOK" }),
      ],
    });
    expect(res.syncErrors).toEqual([
      "Instagram @creator.handle: Instagram token is invalid",
    ]);
    expect(res.synced).toBe(4);
  });
});
