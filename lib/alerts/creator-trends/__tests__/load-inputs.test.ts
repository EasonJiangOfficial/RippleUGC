import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  groupVideosByCreator,
  priorCohortCopyIds,
  toTrendPostInputs,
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
