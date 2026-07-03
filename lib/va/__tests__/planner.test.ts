/**
 * Tests for `getVaPlanner` — the VA RESTRICTED planner read path.
 *
 * Pinned (negative where it matters):
 *  - Queries every phase EXCEPT NOT_STARTED (creativePhase != NOT_STARTED),
 *    scoped to the passed creatorIds (IDOR).
 *  - The prisma select never asks for hashtags / targets / accounts / pay.
 *  - VAs NEVER receive the raw video url (thumbnail only).
 *  - Empty assignment set short-circuits (no DB read).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getVaPlanner } from "@/lib/va/planner";

function dbRow(over: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    userId: "creator-a",
    status: "SCHEDULED",
    creativePhase: "FEEDBACK",
    description: "Caption",
    script: "Script",
    scheduledAt: new Date("2026-07-03T09:00:00Z"),
    campaignId: "camp-1",
    sortOrder: 5,
    editorState: "DONE",
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    video: {
      id: "vid-1",
      filename: "clip.mp4",
      durationSec: 12,
      storagePath: "videos/vid-1.mp4",
      thumbnailPath: "thumbs/vid-1.jpg",
    },
    campaign: { id: "camp-1", name: "Summer", color: "#abc", brandId: null, brand: null },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.scheduledPost.findMany.mockResolvedValue([dbRow()]);
});

describe("getVaPlanner", () => {
  it("excludes NOT_STARTED and scopes to the passed creatorIds", async () => {
    await getVaPlanner(["creator-a", "creator-b"]);
    const arg = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(arg.where.creativePhase).toEqual({ not: "NOT_STARTED" });
    expect(arg.where.userId).toEqual({ in: ["creator-a", "creator-b"] });
  });

  it("never selects hashtags / targets / connected accounts", async () => {
    await getVaPlanner(["creator-a"]);
    const select = mockPrisma.scheduledPost.findMany.mock.calls[0][0].select;
    expect(select.hashtags).toBeUndefined();
    expect(select.targets).toBeUndefined();
  });

  it("NEVER exposes the raw video url to a VA (thumbnail only)", async () => {
    const out = await getVaPlanner(["creator-a"]);
    expect(out.posts[0].video?.url).toBeNull();
    expect(out.posts[0].video?.thumbnailUrl).toBe(
      "https://cdn.example.com/thumbs/vid-1.jpg",
    );
  });

  it("short-circuits on an empty assignment set (no DB read)", async () => {
    const out = await getVaPlanner([]);
    expect(out).toEqual({ campaigns: [], posts: [] });
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("the whole payload is money- and account-safe", async () => {
    const out = await getVaPlanner(["creator-a"]);
    const json = JSON.stringify(out).toLowerCase();
    expect(json).not.toMatch(/hashtag|"targets"|connectedaccount|payout|"pay"|username|token/);
  });
});
