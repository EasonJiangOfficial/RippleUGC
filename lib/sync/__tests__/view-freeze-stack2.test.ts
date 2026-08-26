/**
 * Stack 2 — per-campaign view counting window + force-resync freeze close.
 *
 *  1. resolveViewFreezeDays: campaign override > site setting > 30-day default
 *     (site 30 / campaign 14 / campaign null inheritance pins).
 *  2. Campaign windows drive the sync freeze: an account whose campaign says
 *     14 days freezes a 20-day-old post even when the site says 30 — and a
 *     null campaign window inherits the site's 30 (byte-identical).
 *  3. Owner ruling (stack 2): `force` (OAuth reconnect) NO LONGER bypasses the
 *     freeze — a post beyond its counting window STAYS frozen and its view
 *     count is NOT rewritten by a reconnect resync (IG + TikTok pins).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import axios from "axios";

vi.mock("axios");
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // getSiteSettings' only query. The sync reads the SITE view-freeze window
    // when its caller supplies none, instead of silently falling through to
    // the hardcoded 14-day default (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    platformPost: { upsert: vi.fn() },
    connectedAccount: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: vi.fn(async () => ({})),
}));

import { prisma } from "@/lib/prisma";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";

const DAY_MS = 24 * 60 * 60 * 1000;

// The campaign's counting window rides along on the pay-snapshot query
// (campaignViewFreezeDays) — the sync paths make no second account lookup.
function accountWithCampaignWindow(viewFreezeDays: number | null) {
  vi.mocked(loadCampaignPaySnapshot).mockResolvedValue({
    campaignViewFreezeDays: viewFreezeDays,
  } as never);
}

function igMedia(over: Record<string, unknown> = {}) {
  return {
    id: "ig-1",
    media_type: "VIDEO",
    view_count: 5000,
    like_count: 10,
    comments_count: 2,
    timestamp: new Date().toISOString(),
    ...over,
  };
}

function ttVideo(over: Record<string, unknown> = {}) {
  return {
    id: "tt-1",
    title: "clip",
    cover_image_url: "https://x/c.jpg",
    create_time: Math.floor(Date.now() / 1000),
    view_count: 8000,
    like_count: 5,
    comment_count: 1,
    share_count: 2,
    ...over,
  };
}

function ttListResponse(videos: Record<string, unknown>[]) {
  return { data: { data: { videos, has_more: false, cursor: null } } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);
  accountWithCampaignWindow(null);
});

describe("resolveViewFreezeDays — campaign-over-site inheritance", () => {
  it("campaign 14 overrides site 30", () => {
    expect(resolveViewFreezeDays(14, 30)).toBe(14);
  });
  it("campaign null inherits site 30", () => {
    expect(resolveViewFreezeDays(null, 30)).toBe(30);
  });
  it("campaign null + no site value falls back to the 14-day default", () => {
    // Pay stack 3: DEFAULT_VIEW_FREEZE_DAYS was bumped 30 → 14.
    expect(resolveViewFreezeDays(null, undefined)).toBe(14);
    expect(resolveViewFreezeDays(undefined, null)).toBe(14);
  });
  it("out-of-bounds campaign values clamp to the 1-365 admin bounds", () => {
    expect(resolveViewFreezeDays(0, 30)).toBe(30); // <1 = invalid → inherit
    expect(resolveViewFreezeDays(9999, 30)).toBe(365);
  });
  it("a site value above 365 (inherited path) ALSO clamps to the 365 admin bound", () => {
    // Regression: the site fallback branch previously returned Math.floor(siteDays)
    // unclamped — an out-of-range SiteSettings value leaked here where the
    // campaign branch already clamped. Both branches must clamp.
    expect(resolveViewFreezeDays(null, 9999)).toBe(365);
    expect(resolveViewFreezeDays(undefined, 366)).toBe(365);
  });
});

describe("campaign counting window drives the sync freeze (IG)", () => {
  it("a 20-day-old post FREEZES under a campaign window of 14 even when the site says 30", async () => {
    accountWithCampaignWindow(14);
    const postedAt = new Date(Date.now() - 20 * DAY_MS).toISOString();
    vi.mocked(axios.get).mockResolvedValueOnce({
      data: { data: [igMedia({ timestamp: postedAt })], paging: {} },
    } as never);

    await syncInstagramPosts("acc-1", "ig-user", "token", {
      viewFreezeDays: 30,
    });

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    const update = call.update as Record<string, unknown>;
    expect(update.viewsFrozen).toBe(true);
    expect(update.viewCount).toBeUndefined();
  });

  it("a null campaign window inherits the site's 30 — the same 20-day-old post stays live (byte-identical)", async () => {
    accountWithCampaignWindow(null);
    const postedAt = new Date(Date.now() - 20 * DAY_MS).toISOString();
    vi.mocked(axios.get).mockResolvedValueOnce({
      data: { data: [igMedia({ timestamp: postedAt })], paging: {} },
    } as never);

    await syncInstagramPosts("acc-1", "ig-user", "token", {
      viewFreezeDays: 30,
    });

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    const update = call.update as Record<string, unknown>;
    expect(update.viewsFrozen).toBe(false);
    expect(update.viewCount).toBe(5000);
  });
});

describe("force resync no longer bypasses the freeze (owner ruling)", () => {
  it("IG: a frozen-age post STAYS frozen through an OAuth-reconnect force resync", async () => {
    const postedAt = new Date(Date.now() - 100 * DAY_MS).toISOString();
    vi.mocked(axios.get).mockResolvedValueOnce({
      data: { data: [igMedia({ timestamp: postedAt })], paging: {} },
    } as never);

    await syncInstagramPosts("acc-1", "ig-user", "token", { force: true });

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    const update = call.update as Record<string, unknown>;
    expect(update.viewsFrozen).toBe(true);
    expect(update.viewCount).toBeUndefined();
    expect(update.viewsSyncedAt).toBeUndefined();
  });

  it("TikTok: a frozen-age post STAYS frozen through an OAuth-reconnect force resync", async () => {
    const oldTime = Math.floor((Date.now() - 100 * DAY_MS) / 1000);
    vi.mocked(axios.post).mockResolvedValueOnce(
      ttListResponse([ttVideo({ create_time: oldTime })]) as never,
    );

    await syncTikTokPosts("acc-1", "token", { force: true });

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    const update = call.update as Record<string, unknown>;
    expect(update.viewsFrozen).toBe(true);
    expect(update.viewCount).toBeUndefined();
    expect(update.viewsSyncedAt).toBeUndefined();
  });

  it("IG: force still refreshes a post WITHIN its window (freeze rule, not a throttle, decides)", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce({
      data: { data: [igMedia()], paging: {} },
    } as never);

    await syncInstagramPosts("acc-1", "ig-user", "token", { force: true });

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    const update = call.update as Record<string, unknown>;
    expect(update.viewsFrozen).toBe(false);
    expect(update.viewCount).toBe(5000);
  });
});
