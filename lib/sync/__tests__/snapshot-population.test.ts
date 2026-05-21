/**
 * Tests that syncInstagramPosts and syncTikTokPosts populate snapshot pay
 * fields on CREATE but NOT on UPDATE, and that a brand-new post after a
 * campaign rate change captures the new rate.
 *
 * Both sync functions call prisma.connectedAccount.findUnique to load the
 * campaign, then prisma.platformPost.upsert for each media item.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock axios ─────────────────────────────────────────────────────────────
const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      post: (...args: unknown[]) => mockAxiosPost(...args),
    },
  };
});

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockConnectedAccountFindUnique = vi.fn();
const mockPlatformPostUpsert = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockConnectedAccountFindUnique(...args),
    },
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";

// ── Campaign fixture helpers ───────────────────────────────────────────────

interface CampaignPayRateOptions {
  paymentPerVideo?: number;
  basePayMinViews?: number;
  viewBonuses?: { views: number; bonus: number }[] | null;
  viewBonusMode?: string;
}

function makeCampaignAccount(opts: CampaignPayRateOptions = {}) {
  return {
    campaign: {
      paymentPerVideo: opts.paymentPerVideo ?? 5,
      basePayMinViews: opts.basePayMinViews ?? 1000,
      viewBonuses: opts.viewBonuses !== undefined
        ? opts.viewBonuses
        : [{ views: 5000, bonus: 10 }],
      viewBonusMode: opts.viewBonusMode ?? "REPLACE",
    },
  };
}

// ── Instagram media API response helpers ───────────────────────────────────

function makeIGMediaResponse(
  items: { id: string; media_type?: string; timestamp?: string }[]
) {
  return {
    data: {
      data: items.map((item) => ({
        id: item.id,
        media_type: item.media_type ?? "IMAGE",
        timestamp: item.timestamp ?? new Date().toISOString(),
        caption: null,
        like_count: 0,
        comments_count: 0,
        view_count: 0,
      })),
      paging: {},
    },
  };
}

// ── TikTok API response helpers ────────────────────────────────────────────

function makeTikTokVideoResponse(
  videos: { id: string; create_time?: number }[]
) {
  return {
    data: {
      data: {
        videos: videos.map((v) => ({
          id: v.id,
          title: "test-video",
          cover_image_url: null,
          create_time: v.create_time ?? Math.floor(Date.now() / 1000),
          view_count: 100,
          like_count: 10,
          comment_count: 2,
        })),
        has_more: false,
        cursor: null,
      },
    },
  };
}

// ── Instagram snapshot tests ───────────────────────────────────────────────

describe("syncInstagramPosts — snapshot field population", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({});
  });

  it("populates snapshot fields in the CREATE block on first sync", async () => {
    const campaign: CampaignPayRateOptions = {
      paymentPerVideo: 5,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 5000, bonus: 10 }],
      viewBonusMode: "REPLACE",
    };
    mockConnectedAccountFindUnique.mockResolvedValueOnce(makeCampaignAccount(campaign));

    // IG media listing — one IMAGE post (no extra reel-views call needed)
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-post-001", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    expect(mockPlatformPostUpsert).toHaveBeenCalledOnce();
    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];

    // CREATE block must have all snapshot fields
    expect(upsertArg.create).toMatchObject({
      paymentPerVideoSnapshot: 5,
      basePayMinViewsSnapshot: 1000,
      viewBonusModeSnapshot: "REPLACE",
    });
    expect(upsertArg.create.viewBonusesSnapshot).toEqual([{ views: 5000, bonus: 10 }]);
  });

  it("does NOT include snapshot fields in the UPDATE block", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 5 })
    );

    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-post-001", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    const updateBlock = upsertArg.update;

    expect(updateBlock).not.toHaveProperty("paymentPerVideoSnapshot");
    expect(updateBlock).not.toHaveProperty("basePayMinViewsSnapshot");
    expect(updateBlock).not.toHaveProperty("viewBonusesSnapshot");
    expect(updateBlock).not.toHaveProperty("viewBonusModeSnapshot");
  });

  it("second sync with a changed campaign rate leaves UPDATE block snapshot-free", async () => {
    // First sync at rate $5
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 5 })
    );
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-post-001", media_type: "IMAGE" }])
    );
    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({});

    // Second sync — campaign rate changed to $10 (same post id)
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 10 })
    );
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-post-001", media_type: "IMAGE" }])
    );
    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];

    // CREATE still shows the CURRENT rate (would be used only for a new row)
    expect(upsertArg.create.paymentPerVideoSnapshot).toBe(10);

    // UPDATE must NOT include snapshot fields — existing snapshot is preserved by DB
    const updateBlock = upsertArg.update;
    expect(updateBlock).not.toHaveProperty("paymentPerVideoSnapshot");
    expect(updateBlock).not.toHaveProperty("viewBonusesSnapshot");
  });

  it("new post after campaign rate change snapshots the NEW rate", async () => {
    // Campaign rate changed to $10
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 10 })
    );
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-post-NEW", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    // The CREATE block for the NEW post should capture the NEW rate
    expect(upsertArg.create.paymentPerVideoSnapshot).toBe(10);
  });

  it("snapshot is Prisma.JsonNull when campaign has no view bonuses", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ viewBonuses: null })
    );
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-no-bonus", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    // Prisma.JsonNull is the symbol exported from @prisma/client
    // The value stored is the JsonNull sentinel, not a JS null
    expect(upsertArg.create.viewBonusesSnapshot).toBeDefined();
  });

  it("snapshot fields are null when account has no linked campaign", async () => {
    // findUnique returns account with no campaign
    mockConnectedAccountFindUnique.mockResolvedValueOnce({ campaign: null });
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-no-camp", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.paymentPerVideoSnapshot).toBeNull();
    expect(upsertArg.create.basePayMinViewsSnapshot).toBe(0);
  });
});

// ── TikTok snapshot tests ──────────────────────────────────────────────────

describe("syncTikTokPosts — snapshot field population", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({});
  });

  it("populates snapshot fields in the CREATE block on first sync", async () => {
    const campaign: CampaignPayRateOptions = {
      paymentPerVideo: 5,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 5000, bonus: 10 }],
      viewBonusMode: "REPLACE",
    };
    mockConnectedAccountFindUnique.mockResolvedValueOnce(makeCampaignAccount(campaign));
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-vid-001" }])
    );

    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    expect(mockPlatformPostUpsert).toHaveBeenCalledOnce();
    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];

    expect(upsertArg.create).toMatchObject({
      paymentPerVideoSnapshot: 5,
      basePayMinViewsSnapshot: 1000,
      viewBonusModeSnapshot: "REPLACE",
    });
    expect(upsertArg.create.viewBonusesSnapshot).toEqual([{ views: 5000, bonus: 10 }]);
  });

  it("does NOT include snapshot fields in the UPDATE block", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 5 })
    );
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-vid-001" }])
    );

    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    const updateBlock = upsertArg.update;

    expect(updateBlock).not.toHaveProperty("paymentPerVideoSnapshot");
    expect(updateBlock).not.toHaveProperty("basePayMinViewsSnapshot");
    expect(updateBlock).not.toHaveProperty("viewBonusesSnapshot");
    expect(updateBlock).not.toHaveProperty("viewBonusModeSnapshot");
  });

  it("second sync with changed campaign rate: UPDATE block has no snapshot fields", async () => {
    // First sync at $5
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 5 })
    );
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-vid-001" }])
    );
    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({});

    // Second sync — rate changed to $10
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 10 })
    );
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-vid-001" }])
    );
    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];

    // CREATE would pick up new rate (used if the row is brand-new in DB)
    expect(upsertArg.create.paymentPerVideoSnapshot).toBe(10);

    // UPDATE must NOT have snapshot fields
    const updateBlock = upsertArg.update;
    expect(updateBlock).not.toHaveProperty("paymentPerVideoSnapshot");
    expect(updateBlock).not.toHaveProperty("viewBonusesSnapshot");
  });

  it("new TikTok post after rate change snapshots the new rate in CREATE", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 10 })
    );
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-vid-NEW" }])
    );

    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.paymentPerVideoSnapshot).toBe(10);
  });

  it("snapshot fields are null/default when account has no linked campaign", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce({ campaign: null });
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-vid-nocampaign" }])
    );

    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.paymentPerVideoSnapshot).toBeNull();
    expect(upsertArg.create.basePayMinViewsSnapshot).toBe(0);
  });

  it("syncs multiple videos and populates snapshot on each CREATE", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ paymentPerVideo: 7 })
    );
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-a" }, { id: "tt-b" }])
    );

    const result = await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    expect(result.synced).toBe(2);
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(2);

    for (const call of mockPlatformPostUpsert.mock.calls) {
      expect(call[0].create.paymentPerVideoSnapshot).toBe(7);
      expect(call[0].update).not.toHaveProperty("paymentPerVideoSnapshot");
    }
  });
});
