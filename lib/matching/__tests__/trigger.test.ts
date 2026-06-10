/**
 * Tests for triggerMatchIfCampaignCrossPlatform.
 *
 * The matcher should be enqueued whenever a campaign spans 2+ distinct
 * platforms (any mix of IG / TikTok / YouTube / Facebook) and stay quiet
 * otherwise. Disconnected accounts must not count.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

interface AccountRow {
  campaignId: string;
  platform: Platform;
  disconnectedAt: Date | null;
}

const store = vi.hoisted(() => ({
  accounts: [] as AccountRow[],
  added: [] as { name: string; data: unknown }[],
  findManyThrows: false,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    connectedAccount: {
      findMany: async ({ where }: any = {}) => {
        if (store.findManyThrows) throw new Error("db down");
        return store.accounts
          .filter((a) => a.campaignId === where.campaignId)
          .filter((a) =>
            where.disconnectedAt === null ? a.disconnectedAt === null : true,
          )
          .filter((a) =>
            where.platform?.in ? where.platform.in.includes(a.platform) : true,
          )
          .map((a) => ({ platform: a.platform }));
      },
    },
  };
  return { prisma };
});

vi.mock("@/lib/queue", () => ({
  matchQueue: {
    add: async (name: string, data: unknown) => {
      store.added.push({ name, data });
      return { id: "job-1" };
    },
  },
  matchJobId: (userId: string) => `match-user-${userId}-bucket`,
}));

import { triggerMatchIfCampaignCrossPlatform } from "@/lib/matching/trigger";

function resetStore() {
  store.accounts = [];
  store.added = [];
  store.findManyThrows = false;
}

beforeEach(resetStore);

describe("triggerMatchIfCampaignCrossPlatform", () => {
  it("does NOT fire when the campaign has a single platform", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(0);
  });

  it("does NOT fire when the campaign has no accounts", async () => {
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(0);
  });

  it("fires at exactly 2 platforms (IG + TikTok)", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
      { campaignId: "c1", platform: "TIKTOK", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(1);
    expect(store.added[0].data).toEqual({ userId: "u1" });
  });

  it("fires at 2 platforms when the pair includes YouTube (IG + YouTube)", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
      { campaignId: "c1", platform: "YOUTUBE", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(1);
  });

  it("fires at 2 platforms when the pair is TikTok + YouTube", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "TIKTOK", disconnectedAt: null },
      { campaignId: "c1", platform: "YOUTUBE", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(1);
  });

  it("fires at 3 platforms (IG + TikTok + YouTube)", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
      { campaignId: "c1", platform: "TIKTOK", disconnectedAt: null },
      { campaignId: "c1", platform: "YOUTUBE", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(1);
  });

  it("fires at 2 platforms when the pair includes Facebook (IG + FB)", async () => {
    // FACEBOOK is matchable now — a Facebook account counts toward the
    // 2-platform threshold like any other platform.
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
      { campaignId: "c1", platform: "FACEBOOK", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(1);
  });

  it("fires at all 4 platforms (IG + TikTok + YouTube + FB)", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
      { campaignId: "c1", platform: "TIKTOK", disconnectedAt: null },
      { campaignId: "c1", platform: "YOUTUBE", disconnectedAt: null },
      { campaignId: "c1", platform: "FACEBOOK", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(1);
  });

  it("ignores disconnected accounts — IG live + TikTok disconnected is single-platform", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
      { campaignId: "c1", platform: "TIKTOK", disconnectedAt: new Date() },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(0);
  });

  it("fires when 2 of 3 accounts are live and on different platforms", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
      { campaignId: "c1", platform: "TIKTOK", disconnectedAt: new Date() },
      { campaignId: "c1", platform: "YOUTUBE", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(1);
  });

  it("scopes to the given campaign — accounts on other campaigns do not count", async () => {
    store.accounts = [
      { campaignId: "c1", platform: "INSTAGRAM", disconnectedAt: null },
      { campaignId: "c2", platform: "TIKTOK", disconnectedAt: null },
    ];
    await triggerMatchIfCampaignCrossPlatform("u1", "c1");
    expect(store.added).toHaveLength(0);
  });

  it("never throws when the DB query fails — matching is best-effort", async () => {
    store.findManyThrows = true;
    await expect(
      triggerMatchIfCampaignCrossPlatform("u1", "c1"),
    ).resolves.toBeUndefined();
    expect(store.added).toHaveLength(0);
  });
});
