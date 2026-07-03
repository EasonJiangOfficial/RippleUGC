/**
 * Tests for `getEditorPlanner` — the editor RESTRICTED planner read path.
 *
 * Pinned (negative where it matters):
 *  - Queries ONLY creativePhase EDITING (NOT_STARTED / FILMING / FEEDBACK /
 *    POSTED are excluded), scoped to the passed creatorUserIds (IDOR).
 *  - The prisma select never asks for hashtags / targets / accounts / pay.
 *  - Empty assignment set short-circuits (no DB read).
 *  - Editors get the raw video url; the projected rows carry no leaky key.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getEditorPlanner } from "@/lib/editor/planner";

function dbRow(over: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    userId: "creator-a",
    status: "SCHEDULED",
    creativePhase: "EDITING",
    description: "Caption",
    script: "Script notes",
    scheduledAt: new Date("2026-07-03T09:00:00Z"),
    campaignId: "camp-1",
    sortOrder: 10,
    editorState: "NOT_STARTED",
    referenceVideoType: "TREND_VIDEO",
    referenceVideoId: "ref-1",
    referenceVideoSnapshot: { title: "Ref" },
    video: {
      id: "vid-1",
      filename: "clip.mp4",
      durationSec: 12,
      storagePath: "videos/vid-1.mp4",
      thumbnailPath: "thumbs/vid-1.jpg",
    },
    campaign: {
      id: "camp-1",
      name: "Summer",
      color: "#abc",
      brandId: null,
      brand: null,
    },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.scheduledPost.findMany.mockResolvedValue([dbRow()]);
});

describe("getEditorPlanner", () => {
  it("queries ONLY EDITING rows, scoped to the passed creatorUserIds", async () => {
    await getEditorPlanner(["creator-a", "creator-b"]);
    const arg = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(arg.where.creativePhase).toBe("EDITING");
    expect(arg.where.userId).toEqual({ in: ["creator-a", "creator-b"] });
  });

  it("never selects hashtags / targets / connected accounts", async () => {
    await getEditorPlanner(["creator-a"]);
    const select = mockPrisma.scheduledPost.findMany.mock.calls[0][0].select;
    expect(select.hashtags).toBeUndefined();
    expect(select.firstComment).toBeUndefined();
    expect(select.targets).toBeUndefined();
  });

  it("short-circuits on an empty assignment set (no DB read)", async () => {
    const out = await getEditorPlanner([]);
    expect(out).toEqual({ campaigns: [], posts: [] });
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("editors get the raw video url + the projection is money-safe", async () => {
    const out = await getEditorPlanner(["creator-a"]);
    expect(out.posts[0].video?.url).toBe("https://cdn.example.com/videos/vid-1.mp4");
    expect(out.posts[0].script).toBe("Script notes");
    const json = JSON.stringify(out).toLowerCase();
    expect(json).not.toMatch(/hashtag|"targets"|connectedaccount|payout|"pay"|username/);
  });

  it("surfaces the reference video + derives the campaign list", async () => {
    const out = await getEditorPlanner(["creator-a"]);
    expect(out.posts[0].referenceVideoId).toBe("ref-1");
    expect(out.campaigns.map((c) => c.id)).toEqual(["camp-1"]);
  });
});
