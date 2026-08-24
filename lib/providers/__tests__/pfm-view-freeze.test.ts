/**
 * The view-counting freeze window on the Post-for-Me ingest path.
 *
 * WHY THIS FILE EXISTS. `lib/providers/post-for-me.ts` used to destructure the
 * campaign's window straight into a discard:
 *
 *     const { campaignViewFreezeDays: _viewFreezeDays, ...paySnapshot } = ...
 *
 * PFM carries 100% of production `PlatformPost` rows, so that one line meant
 * the owner-ruled counting window — and all 38 per-campaign overrides — bound
 * NOTHING. Views kept counting toward pay forever: measured on production
 * 2026-08-24, `viewsFrozen` was true on 0 of 25,704 rows while 18,550 had been
 * view-synced past their own day 14. Owner ruling, 2026-08-24: "for postforme
 * view freeze apply it".
 *
 * WHAT IS PINNED HERE.
 *  1. A post past its window freezes: no `viewCount`, no `viewsSyncedAt`, no
 *     un-freeze — on the ordinary upsert-update path AND on the phantom
 *     promotion path. THIS is the test that fails if the window is discarded
 *     again.
 *  2. The PER-CAMPAIGN override wins over the site default in BOTH directions:
 *     a campaign at 60 does NOT freeze a 30-day-old post the site default (14)
 *     would have frozen, and a campaign with a NULL override inherits and
 *     freezes at the site value. That is the condition on the owner's ruling
 *     ("keep the overides"), so it is pinned, not assumed.
 *  3. Engagement counters keep refreshing while frozen — only VIEWS are
 *     pay-counted, matching lib/sync/instagram-sync.ts.
 *  4. `force: true` does NOT bypass the freeze (stack 2 owner ruling: the
 *     freeze is a pay-counting boundary, not a rate-limit throttle).
 *
 * The window resolution itself (campaign > site > shared default) is
 * `resolveViewFreezeDays`, covered in lib/sync/__tests__/view-freeze-stack2.ts.
 * These tests drive the REAL `syncPosts` code path, not the helper.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockUpsert = vi.fn();
const mockUpdateMany = vi.fn();
const mockFindMany = vi.fn();
const mockFindUnique = vi.fn();
/** What `loadCampaignPaySnapshot`'s underlying account lookup returns. */
const mockAccountFindUnique = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: vi.fn(),
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    platformPost: {
      upsert: (...a: unknown[]) => mockUpsert(...a),
      updateMany: (...a: unknown[]) => mockUpdateMany(...a),
      findMany: (...a: unknown[]) => mockFindMany(...a),
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
    },
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockAccountFindUnique(...a),
    },
  },
}));

// Prevents a real, never-closed ioredis connection from the fire-and-forget
// capacity meter (the teardown-error class — see post-for-me-facebook.test.ts).
vi.mock("@/lib/capacity/instrument", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/capacity/instrument")
  >("@/lib/capacity/instrument");
  return { ...actual, meterPostForMePublish: vi.fn() };
});

const DAY_MS = 24 * 60 * 60 * 1000;
/** ISO timestamp for a post published `days` ago. */
function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

function makeAccount(
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount {
  return {
    id: "acc-1",
    userId: "user-001",
    campaignId: "camp-1",
    platform: "INSTAGRAM",
    platformUserId: null,
    username: "creator",
    accessToken: "encrypted-placeholder",
    provider: "POST_FOR_ME",
    providerAccountId: "sa_abc",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ConnectedAccount;
}

/**
 * Point the pay-snapshot lookup at a campaign whose `viewFreezeDays` is
 * `window` — `null` meaning "inherit the site value". This is the SAME query
 * `loadCampaignPaySnapshot` makes; the window rides along on it, so the sync
 * makes no second account lookup.
 */
function campaignWindow(window: number | null): void {
  mockAccountFindUnique.mockResolvedValue({
    id: "acc-1",
    campaign: {
      id: "camp-1",
      viewFreezeDays: window,
      payPerPost: null,
      payPerThousandViews: null,
      bonusThreshold: null,
      bonusAmount: null,
    },
  });
}

function feedWith(item: Record<string, unknown>): void {
  mockAxiosGet.mockResolvedValueOnce({
    data: { data: [item], meta: { cursor: null, has_more: false } },
  });
}

/** One ordinary Instagram feed item carrying real, positive view metrics. */
function reelPostedDaysAgo(days: number, id = "ig_native_1") {
  return {
    platform: "instagram",
    platform_post_id: id,
    posted_at: daysAgoIso(days),
    caption: "leg day",
    media: [{ thumbnail_url: "https://cdn/t.jpg" }],
    metrics: { views: 9000, likes: 120, comments: 7, shares: 3, saved: 11 },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
  process.env.NEXTAUTH_URL = "https://app.example.com";
  delete process.env.POST_FOR_ME_API_BASE;
  mockUpsert.mockResolvedValue({});
  mockUpdateMany.mockResolvedValue({ count: 1 });
  mockFindMany.mockResolvedValue([]); // no phantoms by default
  mockFindUnique.mockResolvedValue({ id: "existing-dbid" });
  campaignWindow(null);
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

/** Run one sync and hand back the upsert's `create` / `update` payloads. */
async function syncOnce(
  options: Record<string, unknown> = {},
  account: ConnectedAccount = makeAccount(),
) {
  const { postForMeProvider } = await import("../post-for-me");
  const res = await postForMeProvider.syncPosts(account, options);
  const call = mockUpsert.mock.calls[0]?.[0] as
    | { create: Record<string, unknown>; update: Record<string, unknown> }
    | undefined;
  return { res, create: call?.create, update: call?.update };
}

describe("PFM freezes a post past its counting window", () => {
  it("REGRESSION PIN: a 40-day-old post under the default window writes NO view columns and freezes", async () => {
    // If the window is ever discarded again, this update writes viewCount 9000
    // and viewsFrozen false, and every assertion below fails.
    feedWith(reelPostedDaysAgo(40));

    const { res, update } = await syncOnce();

    expect(res).toEqual({ synced: 1, errors: 0 });
    expect(update!.viewsFrozen).toBe(true);
    expect(update!.viewCount).toBeUndefined();
    expect(update!.viewsSyncedAt).toBeUndefined();
  });

  it("keeps refreshing the non-pay-counted engagement counters while frozen", async () => {
    feedWith(reelPostedDaysAgo(40));

    const { update } = await syncOnce();

    // Only VIEWS are pay-counted, so only views freeze — same narrow set as
    // lib/sync/instagram-sync.ts.
    expect(update!.likeCount).toBe(120);
    expect(update!.commentCount).toBe(7);
    expect(update!.shareCount).toBe(3);
    expect(update!.savedCount).toBe(11);
  });

  it("a post INSIDE the window still counts: views written, watermark stamped, un-frozen", async () => {
    feedWith(reelPostedDaysAgo(3));

    const { update } = await syncOnce();

    expect(update!.viewCount).toBe(9000);
    expect(update!.viewsSyncedAt).toBeInstanceOf(Date);
    expect(update!.viewsFrozen).toBe(false);
  });

  it("force: true does NOT bypass the freeze (stack 2 ruling — a boundary, not a throttle)", async () => {
    feedWith(reelPostedDaysAgo(40));

    const { update } = await syncOnce({ force: true });

    expect(update!.viewsFrozen).toBe(true);
    expect(update!.viewCount).toBeUndefined();
  });

  it("a row FIRST SEEN already past its window is born frozen, with no freshness stamp", async () => {
    feedWith(reelPostedDaysAgo(40));

    const { create } = await syncOnce();

    expect(create!.viewsFrozen).toBe(true);
    // create has no stored value to protect, so the provider count lands
    // verbatim — but the row is marked final and never looks freshly synced.
    expect(create!.viewCount).toBe(9000);
    expect(create!.viewsSyncedAt).toBeUndefined();
  });

  it("freezes on the PHANTOM PROMOTION path too, not just the ordinary upsert", async () => {
    // A Ripple-published post is promoted from its publish-time phantom row.
    // That claim writes the same metric columns, so it needs the same gate.
    mockFindMany.mockResolvedValue([
      {
        id: "phantom-1",
        caption: "leg day",
        postedAt: new Date(Date.now() - 40 * DAY_MS),
      },
    ]);
    mockFindUnique.mockResolvedValue(null); // no native row yet → phantom branch
    feedWith(reelPostedDaysAgo(40));

    await syncOnce();

    const claim = mockUpdateMany.mock.calls.at(-1)?.[0] as {
      data: Record<string, unknown>;
    };
    expect(claim.data.viewsFrozen).toBe(true);
    expect(claim.data.viewCount).toBeUndefined();
    expect(claim.data.viewsSyncedAt).toBeUndefined();
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe("the PER-CAMPAIGN override wins over the site default", () => {
  it("campaign 60 does NOT freeze a 30-day-old post the site's 14 would have frozen", async () => {
    campaignWindow(60);
    feedWith(reelPostedDaysAgo(30));

    const { update } = await syncOnce({ viewFreezeDays: 14 });

    expect(update!.viewsFrozen).toBe(false);
    expect(update!.viewCount).toBe(9000);
    expect(update!.viewsSyncedAt).toBeInstanceOf(Date);
  });

  it("the same campaign at 60 DOES freeze once the post is past day 60", async () => {
    campaignWindow(60);
    feedWith(reelPostedDaysAgo(70));

    const { update } = await syncOnce({ viewFreezeDays: 14 });

    expect(update!.viewsFrozen).toBe(true);
    expect(update!.viewCount).toBeUndefined();
  });

  it("a NULL campaign override inherits the site value and freezes there", async () => {
    campaignWindow(null);
    feedWith(reelPostedDaysAgo(30));

    const { update } = await syncOnce({ viewFreezeDays: 14 });

    expect(update!.viewsFrozen).toBe(true);
    expect(update!.viewCount).toBeUndefined();
  });

  it("a campaign NARROWER than the site freezes earlier (override wins in BOTH directions)", async () => {
    campaignWindow(7);
    feedWith(reelPostedDaysAgo(10));

    // Site says 30; the campaign's 7 must still bind.
    const { update } = await syncOnce({ viewFreezeDays: 30 });

    expect(update!.viewsFrozen).toBe(true);
    expect(update!.viewCount).toBeUndefined();
  });

  it("with NO site value supplied the chain ends at the shared 14-day default, not a local one", async () => {
    campaignWindow(null);
    feedWith(reelPostedDaysAgo(20));

    // No `viewFreezeDays` option at all — resolveViewFreezeDays terminates at
    // DEFAULT_VIEW_FREEZE_DAYS (14, lib/view-freeze-defaults.ts). A module-local
    // 30 here (the bug PR #1503 fixed) would leave this post counting.
    const { update } = await syncOnce();

    expect(update!.viewsFrozen).toBe(true);
    expect(update!.viewCount).toBeUndefined();
  });
});
