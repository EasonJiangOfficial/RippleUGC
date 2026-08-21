/**
 * The 14-day refresh bound — the EDGES the happy-path tests in
 * lib/providers/__tests__/outstand.test.ts do not reach.
 *
 * Owner, 2026-08-20: a connect imports "all posts ever", and "for refreshing
 * views and stuff it would just do in the last 14 days". That split is carried
 * by ONE tri-state option (`OutstandSyncOptions.recentDays`), and a tri-state
 * is exactly the shape that rots quietly:
 *
 *   undefined → REFRESH_WINDOW_DAYS (the recurring cron, which cannot pass a
 *               provider-specific option because it goes through the generic
 *               `PostingProvider` seam);
 *   a number  → that many days;
 *   null      → UNBOUNDED.
 *
 * Written `options.recentDays ?? REFRESH_WINDOW_DAYS`, `null` would silently
 * become 14 and every connect-time import would lose the back catalogue it
 * exists to fetch. Written `options.recentDays || REFRESH_WINDOW_DAYS`, `0`
 * would too. Both spellings are one keystroke from the correct one, so all
 * three states are pinned here.
 *
 * Locked here:
 *   - the CRON's real entry point (`outstandProvider.syncPosts`) gets the
 *     14-day default, not the full catalogue;
 *   - the window boundary is INCLUSIVE at exactly the cutoff, so a post does
 *     not fall out of the refresh a millisecond early;
 *   - `recentDays: 0` means zero days, not "fall back to 14";
 *   - the analytics budget is spent on what the window SELECTED, so bounding
 *     the refresh actually buys back the request budget it was added for.
 *
 * axios is mocked; the real syncOutstandPosts, the real paged walker and the
 * real write guards all run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mockAxiosGet = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();
const mockAppendViewSnapshot = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { ...actual.default, get: (...a: unknown[]) => mockAxiosGet(...a) },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/analytics/view-snapshots", () => ({
  appendViewSnapshot: (...a: unknown[]) => mockAppendViewSnapshot(...a),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: {
      upsert: (...a: unknown[]) => mockPlatformPostUpsert(...a),
      updateMany: (...a: unknown[]) => mockPlatformPostUpdateMany(...a),
    },
    connectedAccount: { findUnique: async () => ({ campaign: null }) },
  },
}));

import {
  outstandProvider,
  syncOutstandPosts,
  REFRESH_WINDOW_DAYS,
  MAX_ANALYTICS_CALLS_PER_SYNC,
} from "../outstand";

const NOW = new Date("2026-08-20T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_ID = "sa_outstand_1";

function makeAccount(over: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "ca_1",
    userId: "u_1",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig_1",
    username: "rippletest",
    provider: "OUTSTAND",
    providerAccountId: ACCOUNT_ID,
    ...over,
  } as unknown as ConnectedAccount;
}

/** One published post for this account, published at `publishedAt`. */
function post(id: string, platformPostId: string, publishedAt: Date) {
  return {
    id,
    content: `caption ${id}`,
    socialAccounts: [
      {
        id: ACCOUNT_ID,
        network: "instagram",
        status: "published",
        platformPostId,
        publishedAt: publishedAt.toISOString(),
      },
    ],
  };
}

/** Serve the paged feed, and 404 every analytics read unless told otherwise. */
function mockFeed(posts: unknown[], analytics?: () => unknown) {
  mockAxiosGet.mockImplementation(
    async (url: string, cfg?: { params?: { limit?: number; offset?: number } }) => {
      if (/\/analytics$/.test(url)) {
        if (!analytics) {
          throw Object.assign(new Error("404"), {
            isAxiosError: true,
            response: { status: 404, data: {}, headers: {} },
            config: {},
            toJSON: () => ({}),
          });
        }
        return analytics();
      }
      const limit = cfg?.params?.limit ?? 100;
      const offset = cfg?.params?.offset ?? 0;
      return {
        data: {
          success: true,
          posts: posts.slice(offset, offset + limit),
          pagination: { total: posts.length },
        },
      };
    },
  );
}

/** Every platformPostId the sync actually wrote an identity row for. */
function upserted(): string[] {
  return mockPlatformPostUpsert.mock.calls.map(
    (c) => c[0].where.connectedAccountId_platformPostId.platformPostId,
  );
}

/** Distinct post ids the analytics endpoint was asked about. */
function analyticsPostIds(): string[] {
  const ids = new Set<string>();
  for (const c of mockAxiosGet.mock.calls) {
    const m = /\/posts\/([^/]+)\/analytics$/.exec(String(c[0]));
    if (m) ids.add(m[1]);
  }
  return [...ids];
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OUTSTAND_API_KEY = "test-key";
  process.env.OUTSTAND_API_BASE = "https://api.outstand.test/v1";
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockPlatformPostUpsert.mockResolvedValue({ id: "pp" });
  mockPlatformPostUpdateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.OUTSTAND_API_BASE;
});

describe("the cron's own entry point", () => {
  /**
   * THE PATH THAT ACTUALLY RUNS HOURLY. The recurring refresh reaches Outstand
   * through `syncAccountPosts` → `PostingProvider.syncPosts`, whose signature
   * only knows the provider-agnostic `SyncOptions` and so can never pass
   * `recentDays`. If the default landed on the wrong side of the tri-state,
   * every hourly tick would re-poll analytics for every post a creator has
   * ever made — which is precisely the ~4-minute, 191-call run that forced the
   * window to exist.
   */
  it("applies the 14-day default through the PostingProvider seam", async () => {
    mockFeed([
      post("p_new", "ig_new", new Date(NOW.getTime() - 2 * DAY_MS)),
      post("p_old", "ig_old", new Date(NOW.getTime() - 90 * DAY_MS)),
    ]);

    const r = await outstandProvider.syncPosts(makeAccount());

    expect(r.synced).toBe(1);
    expect(upserted()).toEqual(["ig_new"]);
  });

  it("passes an explicit SyncOptions object through without widening it", async () => {
    mockFeed([post("p_old", "ig_old", new Date(NOW.getTime() - 90 * DAY_MS))]);

    // An empty options object is NOT `recentDays: null`. A `{}` that widened
    // to the full catalogue would put the cron back where it started.
    const r = await outstandProvider.syncPosts(makeAccount(), {});

    expect(r.synced).toBe(0);
    expect(upserted()).toEqual([]);
  });
});

describe("the window boundary", () => {
  /**
   * INCLUSIVE at the cutoff. A post published exactly 14 days ago is still in
   * the window; `>` instead of `>=` would drop it. Not academic: the cron runs
   * hourly, so there is always a post sitting within an hour of the edge, and
   * an exclusive bound stops refreshing it one tick early — for a post that,
   * being ~14 days old, is usually still accruing views.
   */
  it("KEEPS a post published exactly at the cutoff", async () => {
    mockFeed([post("p_edge", "ig_edge", new Date(NOW.getTime() - REFRESH_WINDOW_DAYS * DAY_MS))]);

    const r = await syncOutstandPosts(makeAccount());

    expect(r.synced).toBe(1);
    expect(upserted()).toEqual(["ig_edge"]);
  });

  it("drops a post one millisecond older than the cutoff", async () => {
    mockFeed([
      post("p_past", "ig_past", new Date(NOW.getTime() - REFRESH_WINDOW_DAYS * DAY_MS - 1)),
    ]);

    const r = await syncOutstandPosts(makeAccount());

    expect(r.synced).toBe(0);
    // Not written with a stale value, not zeroed — never addressed at all.
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalled();
  });
});

describe("recentDays tri-state", () => {
  /**
   * `0` is a real number and must be honoured as zero days. This is the test
   * that fails if the default is ever written with `||` — and it is the same
   * class of bug as `null` collapsing to 14 under `??`, which would silently
   * amputate every connect-time back-catalogue import.
   */
  it("recentDays: 0 refreshes nothing, it does not fall back to 14 days", async () => {
    mockFeed([post("p_new", "ig_new", new Date(NOW.getTime() - 2 * DAY_MS))]);

    const r = await syncOutstandPosts(makeAccount(), { recentDays: 0 });

    expect(r.synced).toBe(0);
    expect(upserted()).toEqual([]);
  });

  it("an explicit recentDays overrides the default in both directions", async () => {
    const posts = [
      post("p_3d", "ig_3d", new Date(NOW.getTime() - 3 * DAY_MS)),
      post("p_30d", "ig_30d", new Date(NOW.getTime() - 30 * DAY_MS)),
    ];

    mockFeed(posts);
    expect((await syncOutstandPosts(makeAccount(), { recentDays: 60 })).synced).toBe(2);

    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp" });
    mockFeed(posts);
    expect((await syncOutstandPosts(makeAccount(), { recentDays: 1 })).synced).toBe(0);
  });
});

describe("the analytics budget follows the window", () => {
  /**
   * The point of the bound is the REQUEST BUDGET, not the row count: each
   * `GET /posts/{id}/analytics` measured ~1.2s live. If the budget were still
   * computed from the whole catalogue, the window would save nothing on the
   * only axis that was over the ceiling.
   */
  it("spends analytics calls only on the posts inside the window", async () => {
    const posts = [
      post("p_a", "ig_a", new Date(NOW.getTime() - 1 * DAY_MS)),
      post("p_b", "ig_b", new Date(NOW.getTime() - 2 * DAY_MS)),
      ...Array.from({ length: 300 }, (_, i) =>
        post(`p_old_${i}`, `ig_old_${i}`, new Date(NOW.getTime() - (60 + i) * DAY_MS)),
      ),
    ];
    mockFeed(posts, () => ({ data: { success: true, data: { engagement: { views: 5 } } } }));

    const r = await syncOutstandPosts(makeAccount());

    expect(r.synced).toBe(2);
    // Two, not 200 (the cap) and not 302 (the catalogue).
    expect(analyticsPostIds().sort()).toEqual(["p_a", "p_b"]);
    expect(analyticsPostIds().length).toBeLessThan(MAX_ANALYTICS_CALLS_PER_SYNC);
  });
});
