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
const mockOverrideFindFirst = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    // getSiteSettings' only query. The sync reads the SITE view-freeze window
    // when its caller supplies none, instead of silently falling through to
    // the hardcoded 14-day default (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockConnectedAccountFindUnique(...args),
    },
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    creatorPaymentOverride: {
      findFirst: (...args: unknown[]) => mockOverrideFindFirst(...args),
    },
    campaign: {
      count: vi.fn().mockResolvedValue(1),
    },
  },
}));

import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";

// ── Campaign fixture helpers ───────────────────────────────────────────────

interface CampaignPayRateOptions {
  paymentPerVideo?: number;
  basePayMinViews?: number;
  viewBonuses?: { views: number; bonus: number }[] | null;
  viewBonusMode?: string;
  cpmRate?: number | null;
  cpmViewUnit?: number;
  cpmCapViews?: number | null;
  cpmTiers?: { views: number; ratePerUnit: number }[] | null;
  cpmMode?: string;
  cpmMinViews?: number | null;
  brandId?: string | null;
}

function makeCampaignAccount(opts: CampaignPayRateOptions = {}) {
  return {
    userId: "creator-1",
    campaign: {
      brandId: opts.brandId ?? null,
      paymentPerVideo: opts.paymentPerVideo ?? 5,
      basePayMinViews: opts.basePayMinViews ?? 1000,
      viewBonuses: opts.viewBonuses !== undefined
        ? opts.viewBonuses
        : [{ views: 5000, bonus: 10 }],
      viewBonusMode: opts.viewBonusMode ?? "REPLACE",
      cpmRate: opts.cpmRate ?? null,
      cpmViewUnit: opts.cpmViewUnit ?? 1000,
      cpmCapViews: opts.cpmCapViews ?? null,
      cpmTiers: opts.cpmTiers ?? null,
      cpmMode: opts.cpmMode ?? "ADD",
      cpmMinViews: opts.cpmMinViews ?? null,
    },
  };
}

// ── Instagram media API response helpers ───────────────────────────────────

function makeIGMediaResponse(
  items: {
    id: string;
    media_type?: string;
    timestamp?: string;
    view_count?: number;
  }[]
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
        view_count: item.view_count ?? 0,
      })),
      paging: {},
    },
  };
}

// ── TikTok API response helpers ────────────────────────────────────────────

function makeTikTokVideoResponse(
  videos: { id: string; create_time?: number; view_count?: number }[]
) {
  return {
    data: {
      data: {
        videos: videos.map((v) => ({
          id: v.id,
          title: "test-video",
          cover_image_url: null,
          create_time: v.create_time ?? Math.floor(Date.now() / 1000),
          view_count: v.view_count ?? 100,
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

// ── CPM snapshot fields ────────────────────────────────────────────────────

describe("CPM snapshot population (CREATE only, like the base-pay snapshot)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({});
    mockOverrideFindFirst.mockResolvedValue(null);
  });

  it("IG sync writes the cpm* snapshot on CREATE and never on UPDATE", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({
        cpmRate: 2,
        cpmViewUnit: 1000,
        cpmCapViews: 500_000,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1.5 }],
      })
    );
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-cpm-1", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create).toMatchObject({
      cpmRateSnapshot: 2,
      cpmViewUnitSnapshot: 1000,
      cpmCapViewsSnapshot: 500_000,
    });
    expect(upsertArg.create.cpmTiersSnapshot).toEqual([
      { views: 500_000, ratePerUnit: 1.5 },
    ]);
    for (const key of [
      "cpmRateSnapshot",
      "cpmViewUnitSnapshot",
      "cpmCapViewsSnapshot",
      "cpmTiersSnapshot",
    ]) {
      expect(upsertArg.update).not.toHaveProperty(key);
    }
  });

  it("TikTok sync writes the cpm* snapshot on CREATE and never on UPDATE", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ cpmRate: 1.25, cpmViewUnit: 100 })
    );
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-cpm-1" }])
    );

    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.cpmRateSnapshot).toBe(1.25);
    expect(upsertArg.create.cpmViewUnitSnapshot).toBe(100);
    expect(upsertArg.update).not.toHaveProperty("cpmRateSnapshot");
  });

  it("no campaign → null/default cpm snapshot", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce({
      userId: "creator-1",
      campaign: null,
    });
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-nocamp-cpm", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.cpmRateSnapshot).toBeNull();
    expect(upsertArg.create.cpmViewUnitSnapshot).toBe(1000);
    expect(upsertArg.create.cpmCapViewsSnapshot).toBeNull();
  });
});

// ── Per-creator override resolution at snapshot time ──────────────────────

describe("loadCampaignPaySnapshot — CreatorPaymentOverride resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOverrideFindFirst.mockResolvedValue(null);
  });

  it("creator-own campaign (no brandId) NEVER queries overrides", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ brandId: null })
    );
    const snap = await loadCampaignPaySnapshot("acct-1");
    expect(mockOverrideFindFirst).not.toHaveBeenCalled();
    expect(snap.paymentPerVideoSnapshot).toBe(5);
  });

  it("brand campaign with NO override snapshots the campaign values", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ brandId: "brand-1", cpmRate: 2 })
    );
    const snap = await loadCampaignPaySnapshot("acct-1");
    expect(mockOverrideFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          creatorId: "creator-1",
          campaign: { brandId: "brand-1" },
        },
      }),
    );
    expect(snap.paymentPerVideoSnapshot).toBe(5);
    expect(snap.cpmRateSnapshot).toBe(2);
  });

  it("override fields are resolved PER FIELD into the snapshot", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({
        brandId: "brand-1",
        paymentPerVideo: 25,
        cpmRate: 2,
        cpmCapViews: 500_000,
      })
    );
    // Brand bumped Alice's base pay + gave her a custom CPM rate; everything
    // else (min views, bonuses, cap, unit) inherits.
    mockOverrideFindFirst.mockResolvedValueOnce({
      paymentPerVideo: 40,
      basePayMinViews: null,
      viewBonuses: null,
      viewBonusMode: null,
      cpmRate: 3,
      cpmViewUnit: null,
      cpmCapViews: null,
      cpmTiers: null,
    });

    const snap = await loadCampaignPaySnapshot("acct-1");
    expect(snap.paymentPerVideoSnapshot).toBe(40); // overridden
    expect(snap.cpmRateSnapshot).toBe(3); // overridden
    expect(snap.basePayMinViewsSnapshot).toBe(1000); // inherited
    expect(snap.cpmCapViewsSnapshot).toBe(500_000); // inherited
    expect(snap.viewBonusesSnapshot).toEqual([{ views: 5000, bonus: 10 }]); // inherited
  });

  it("a new post after an override change captures the override-resolved rate (IG create path)", async () => {
    mockPlatformPostUpsert.mockResolvedValue({});
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ brandId: "brand-1", paymentPerVideo: 25 })
    );
    mockOverrideFindFirst.mockResolvedValueOnce({
      paymentPerVideo: 40,
      basePayMinViews: null,
      viewBonuses: null,
      viewBonusMode: null,
      cpmRate: null,
      cpmViewUnit: null,
      cpmCapViews: null,
      cpmTiers: null,
    });
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-after-override", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.paymentPerVideoSnapshot).toBe(40);
    // And, as always, the UPDATE branch carries no snapshot fields — posts
    // synced BEFORE the override keep their original rate (never reprice).
    expect(upsertArg.update).not.toHaveProperty("paymentPerVideoSnapshot");
  });
});

// ── Milestone marker seeding (incident 2026-06-11) ─────────────────────────
//
// A post FIRST SEEN by a sync at high views is history, not a fresh milestone
// crossing. The CREATE branch must seed milestoneEmailedViews at the post's
// current tier (null below 5k) so the congrats cron only emails FUTURE
// growth; the UPDATE branch must never touch the marker (markTierEmailed
// owns advancement after a send — growth on existing rows is exactly what
// the cron emails).

describe("milestone marker seeding — CREATE only, never UPDATE", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({});
  });

  it("IG: a reel first seen at 60k views seeds the 50k marker on CREATE", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(makeCampaignAccount());
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([
        { id: "ig-historical", media_type: "VIDEO", view_count: 60_000 },
      ])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.milestoneEmailedViews).toBe(50_000);
  });

  it("IG: a sub-5k post seeds null (eligible for future crossings)", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(makeCampaignAccount());
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([
        { id: "ig-fresh", media_type: "VIDEO", view_count: 4_999 },
      ])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.milestoneEmailedViews).toBeNull();
  });

  it("IG: the UPDATE branch never sets the marker", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(makeCampaignAccount());
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([
        { id: "ig-growth", media_type: "VIDEO", view_count: 1_200_000 },
      ])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.update).not.toHaveProperty("milestoneEmailedViews");
  });

  it("TikTok: a video first seen at 60k views seeds the 50k marker on CREATE", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(makeCampaignAccount());
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-historical", view_count: 60_000 }])
    );

    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.milestoneEmailedViews).toBe(50_000);
  });

  it("TikTok: a sub-5k video seeds null and the UPDATE branch never sets the marker", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(makeCampaignAccount());
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-fresh", view_count: 100 }])
    );

    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.milestoneEmailedViews).toBeNull();
    expect(upsertArg.update).not.toHaveProperty("milestoneEmailedViews");
  });

  it("seeds exact tier boundaries (5,000 counts as crossed)", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(makeCampaignAccount());
    mockAxiosPost.mockResolvedValueOnce(
      makeTikTokVideoResponse([{ id: "tt-boundary", view_count: 5_000 }])
    );

    await syncTikTokPosts("acct-tt-1", "token-tt-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.milestoneEmailedViews).toBe(5_000);
  });
});

// ── cpmMode + cpmMinViews snapshot round-trip ──────────────────────────────

describe("cpmMode + cpmMinViews snapshot population (CREATE only)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({});
    mockOverrideFindFirst.mockResolvedValue(null);
  });

  it("IG sync writes cpmModeSnapshot + cpmMinViewsSnapshot on CREATE, never on UPDATE", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({
        cpmRate: 2,
        cpmMode: "REPLACE",
        cpmMinViews: 10_000,
      })
    );
    mockAxiosGet.mockResolvedValueOnce(
      makeIGMediaResponse([{ id: "ig-mode-1", media_type: "IMAGE" }])
    );

    await syncInstagramPosts("acct-1", "ig-user-1", "token-abc");

    const upsertArg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsertArg.create.cpmModeSnapshot).toBe("REPLACE");
    expect(upsertArg.create.cpmMinViewsSnapshot).toBe(10_000);
    expect(upsertArg.update).not.toHaveProperty("cpmModeSnapshot");
    expect(upsertArg.update).not.toHaveProperty("cpmMinViewsSnapshot");
  });

  it("defaults snapshot as ADD + null floor (today's behavior)", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({ cpmRate: 2 })
    );
    const snap = await loadCampaignPaySnapshot("acct-1");
    expect(snap.cpmModeSnapshot).toBe("ADD");
    expect(snap.cpmMinViewsSnapshot).toBeNull();
  });

  it("a LEGACY campaign shape without the new columns snapshots ADD + null", async () => {
    const account = makeCampaignAccount({ cpmRate: 2 }) as {
      userId: string;
      campaign: Record<string, unknown>;
    };
    delete account.campaign.cpmMode;
    delete account.campaign.cpmMinViews;
    mockConnectedAccountFindUnique.mockResolvedValueOnce(account);
    const snap = await loadCampaignPaySnapshot("acct-1");
    expect(snap.cpmModeSnapshot).toBe("ADD");
    expect(snap.cpmMinViewsSnapshot).toBeNull();
  });

  it("no campaign at all → ADD + null floor in the empty snapshot", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce({
      userId: "creator-1",
      campaign: null,
    });
    const snap = await loadCampaignPaySnapshot("acct-1");
    expect(snap.cpmModeSnapshot).toBe("ADD");
    expect(snap.cpmMinViewsSnapshot).toBeNull();
  });

  it("override cpmMode/cpmMinViews slots resolve per field (null = inherit, 0 = explicit)", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({
        brandId: "brand-1",
        cpmRate: 2,
        cpmMode: "ADD",
        cpmMinViews: 10_000,
      })
    );
    // Alice's deal: REPLACE composition, floor explicitly removed (0).
    mockOverrideFindFirst.mockResolvedValueOnce({
      paymentPerVideo: null,
      basePayMinViews: null,
      viewBonuses: null,
      viewBonusMode: null,
      cpmRate: null,
      cpmViewUnit: null,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "REPLACE",
      cpmMinViews: 0,
    });
    const snap = await loadCampaignPaySnapshot("acct-1");
    expect(snap.cpmModeSnapshot).toBe("REPLACE"); // overridden
    expect(snap.cpmMinViewsSnapshot).toBe(0); // explicit zero, NOT inherit
    expect(snap.cpmRateSnapshot).toBe(2); // inherited
  });

  it("an all-null override inherits the campaign's mode + floor", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce(
      makeCampaignAccount({
        brandId: "brand-1",
        cpmRate: 2,
        cpmMode: "REPLACE",
        cpmMinViews: 25_000,
      })
    );
    mockOverrideFindFirst.mockResolvedValueOnce({
      paymentPerVideo: null,
      basePayMinViews: null,
      viewBonuses: null,
      viewBonusMode: null,
      cpmRate: null,
      cpmViewUnit: null,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: null,
      cpmMinViews: null,
    });
    const snap = await loadCampaignPaySnapshot("acct-1");
    expect(snap.cpmModeSnapshot).toBe("REPLACE");
    expect(snap.cpmMinViewsSnapshot).toBe(25_000);
  });
});
