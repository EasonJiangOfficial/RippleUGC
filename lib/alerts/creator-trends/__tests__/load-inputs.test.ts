import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  groupVideosByCreator,
  lifetimeVideosByCreator,
  priorCohortCopyIds,
  toTrendPostInputs,
  type LifetimeVideoRow,
  type TrendVideoRow,
} from "@/lib/alerts/creator-trends/load-inputs";

const NOW = new Date("2026-11-05T09:15:00.000Z");
const HOUR = 60 * 60 * 1000;

function row(id: string, postedAt: Date, views: number, over: Partial<TrendVideoRow> = {}): TrendVideoRow {
  return {
    id,
    connectedAccountId: "acc-a",
    connectedAccount: { userId: "creator-a", campaignId: null },
    platform: "TIKTOK",
    platformPostId: id,
    permalinkUrl: null,
    mediaType: "VIDEO",
    unifiedVideoLink: null,
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    viewCount: views,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt,
    ...over,
  };
}

describe("toTrendPostInputs · same-age prior views", () => {
  // now − 7d = 2026-10-29T09:15Z. Prior cohort = 2026-10-23T00:00Z .. 2026-10-30T00:00Z.
  const sameAge = new Date(NOW.getTime() - 7 * 24 * HOUR);

  it("takes the max over a video's copies, 0 when posted after now − 7d, null when unknown", () => {
    const shared = { unifiedVideoLink: { unifiedVideoId: "uv-1" } };
    const groups = groupVideosByCreator([
      row("tt", new Date("2026-10-25T10:00:00Z"), 50_000, shared),
      row("fb", new Date("2026-10-25T11:00:00Z"), 60_000, { ...shared, platform: "FACEBOOK" }),
      row("late", new Date(sameAge.getTime() + HOUR), 900),
      row("unsynced", new Date("2026-10-26T10:00:00Z"), 700),
      row("image", new Date("2026-10-26T10:00:00Z"), 99_999, { mediaType: "IMAGE" }),
    ]);
    expect(priorCohortCopyIds(groups, NOW).sort()).toEqual(["fb", "late", "tt", "unsynced"]);

    const inputs = toTrendPostInputs(
      groups.get("creator-a") ?? [],
      new Map([["tt", 20_000], ["fb", 30_000]]),
      NOW,
    );
    const byId = new Map(inputs.map((p) => [p.postId, p]));
    expect(inputs).toHaveLength(3);
    expect(byId.get("fb")).toMatchObject({ viewCount: 60_000, priorViewCount: 30_000 });
    expect(byId.get("late")?.priorViewCount).toBe(0);
    expect(byId.get("unsynced")?.priorViewCount).toBeNull();
  });
});

describe("lifetimeVideosByCreator", () => {
  it("joins copies on the same edges as the scan (scheduled post, permalink), not only unified links", () => {
    const life = (id: string, platform: string, over: Partial<LifetimeVideoRow> = {}): LifetimeVideoRow => ({
      id, connectedAccountId: "acc-a", platform: platform as LifetimeVideoRow["platform"], platformPostId: id, permalinkUrl: null,
      unifiedVideoLink: null, scheduledPostTarget: null, facebookCrosspostTarget: null,
      postedAt: new Date("2026-09-01T10:00:00Z"), ...over,
    });
    const rows = [
      life("v1-tt", "TIKTOK", { scheduledPostTarget: { scheduledPostId: "sp-1" } }),
      life("v1-ig", "INSTAGRAM", { scheduledPostTarget: { scheduledPostId: "sp-1" } }),
      life("v1-fb", "FACEBOOK", { facebookCrosspostTarget: { scheduledPostId: "sp-1" } }),
      life("v2-tt", "TIKTOK", { scheduledPostTarget: { scheduledPostId: "sp-2" } }),
      life("v2-ig", "INSTAGRAM", { scheduledPostTarget: { scheduledPostId: "sp-2" } }),
      life("v2-fb", "FACEBOOK", { postedAt: new Date("2026-09-03T10:00:00Z"), facebookCrosspostTarget: { scheduledPostId: "sp-2" } }),
    ];
    expect(lifetimeVideosByCreator(rows, new Map([["acc-a", "creator-a"]])).get("creator-a")).toEqual({
      lifetimeVideos: 2,
      lastPostedAt: new Date("2026-09-03T10:00:00Z"),
    });
  });
});
