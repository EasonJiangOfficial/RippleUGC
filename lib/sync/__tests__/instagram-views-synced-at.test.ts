/**
 * viewsSyncedAt freshness stamp — Instagram direct sync (test 12, IG path).
 *
 * syncInstagramPosts writes viewCount FROM the Graph fetch on CREATE and on the
 * non-frozen UPDATE branch → both must stamp viewsSyncedAt. The FROZEN update
 * branch writes NO viewCount (rate-limit throttle) → it must NOT stamp
 * (negative). The upsert call carries both `create` and `update`, so one drive
 * asserts both branches.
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
    platformPost: { upsert: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
  },
}));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: vi.fn(async () => ({})),
}));

import { prisma } from "@/lib/prisma";
import { syncInstagramPosts } from "@/lib/sync/instagram-sync";

function media(over: Record<string, unknown> = {}) {
  return {
    id: "ig-1",
    media_type: "VIDEO",
    view_count: 5000,
    like_count: 10,
    comments_count: 2,
    // Recent → NOT frozen.
    timestamp: new Date().toISOString(),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);
});

describe("syncInstagramPosts — viewsSyncedAt stamp", () => {
  it("stamps viewsSyncedAt on BOTH create and the non-frozen update branch", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce({
      data: { data: [media()], paging: {} },
    } as never);

    await syncInstagramPosts("acc-1", "ig-user", "token");

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(call.create.viewsSyncedAt).toBeInstanceOf(Date);
    expect(call.create.viewCount).toBe(5000);
    // Non-frozen update carries a fresh viewCount → stamped.
    expect((call.update as Record<string, unknown>).viewsSyncedAt).toBeInstanceOf(Date);
    expect((call.update as Record<string, unknown>).viewCount).toBe(5000);
  });

  it("skips older and undated media before fetching per-post insights", async () => {
    const orgRefreshAt = new Date();
    const cutoff = new Date(orgRefreshAt.getTime() - 14 * 86_400_000);
    vi.mocked(prisma.platformPost.findMany).mockResolvedValueOnce([
      { platformPostId: "old-stored" },
    ] as never);
    vi.mocked(axios.get).mockResolvedValueOnce({
      data: { data: [
        media({ id: "old", timestamp: new Date(cutoff.getTime() - 1).toISOString(), view_count: undefined }),
        media({ id: "undated", timestamp: undefined }),
        media({ id: "boundary", timestamp: cutoff.toISOString() }),
        media({ id: "old-stored" }),
      ] },
    });

    const result = await syncInstagramPosts("acc-1", "ig-user", "token", { orgRefreshAt, viewFreezeDays: 7 });

    expect(result).toEqual({ synced: 1, errors: 0 });
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.platformPost.upsert).mock.calls.map(([args]) => args.create.platformPostId))
      .toEqual(["boundary"]);
  });

  it("does NOT stamp viewsSyncedAt on the FROZEN update branch (no view fetch)", async () => {
    // Posted 100 days ago → beyond the 30-day freeze window → frozen.
    const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
    vi.mocked(axios.get).mockResolvedValueOnce({
      data: { data: [media({ timestamp: old })], paging: {} },
    } as never);

    await syncInstagramPosts("acc-1", "ig-user", "token");

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    // Frozen update = { viewsFrozen: true } only — no viewCount, no stamp.
    expect((call.update as Record<string, unknown>).viewsSyncedAt).toBeUndefined();
    expect((call.update as Record<string, unknown>).viewCount).toBeUndefined();
    expect((call.update as Record<string, unknown>).viewsFrozen).toBe(true);
  });
});
