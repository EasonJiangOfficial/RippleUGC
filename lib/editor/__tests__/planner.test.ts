import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * Tests for `getEditorPlanner` — the editor RESTRICTED planner read path.
 *
 * Pinned (negative where it matters):
 *  - Queries the EDITING + FEEDBACK sections (req C), scoped to the passed
 *    creatorUserIds (IDOR); NOT_STARTED / FILMING / POSTED are excluded.
 *  - The prisma select never asks for hashtags / targets / accounts / pay.
 *  - Empty assignment set short-circuits (no DB read).
 *  - Editors get the raw video url; the projected rows carry no leaky key.
 *  - A paused post surfaces its open break (req D affordance).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn() },
  editBreak: { findMany: vi.fn() },
  // Durable revision note (owner directive 2026-07-10): the non-Ultra
  // durability-gap fix.
  postRevisionEvent: { findMany: vi.fn() },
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
    editNetMs: 0,
    editBreakCount: 0,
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
  mockPrisma.editBreak.findMany.mockResolvedValue([]);
  mockPrisma.postRevisionEvent.findMany.mockResolvedValue([]);
});

describe("getEditorPlanner", () => {
  it("projects the hand-off note for the assigned editor, bounded by creatorUserIds", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      dbRow({ editorHandOffNote: "Keep the jump cuts", editedByUserId: "ed-1" }),
      dbRow({ id: "post-2", editedByUserId: "ed-1" }),
    ]);
    const out = await getEditorPlanner(["creator-a"], "ed-1");
    expect(out.posts.map((p) => p.handOffNote)).toEqual(["Keep the jump cuts", null]);
    const arg = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(arg.select.editorHandOffNote).toBe(true);
    expect(arg.select.editedByUserId).toBe(true);
    // An unassigned editor has no creator ids: no read, so no note.
    expect((await getEditorPlanner([])).posts).toEqual([]);
  });

  it("hides the note from another editor assigned to the same creator, and fails closed with no viewer id", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      dbRow({ editorHandOffNote: "Keep the jump cuts", editedByUserId: "ed-1" }),
    ]);
    expect((await getEditorPlanner(["creator-a"], "ed-2")).posts[0].handOffNote).toBeNull();
    expect((await getEditorPlanner(["creator-a"], null)).posts[0].handOffNote).toBeNull();
    expect((await getEditorPlanner(["creator-a"])).posts[0].handOffNote).toBeNull();
  });

  it("queries the EDITING + FEEDBACK sections, scoped to the passed creatorUserIds", async () => {
    await getEditorPlanner(["creator-a", "creator-b"]);
    const arg = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(arg.where.OR).toEqual([OUT_AT_EDITOR_WHERE, { creativePhase: "FEEDBACK", editorState: "DONE", plannedEditRequests: { none: {} }, batchEditRequest: null }]);
    expect(arg.where.userId).toEqual({ in: ["creator-a", "creator-b"] });
  });

  it("attaches the OPEN break to a paused post (req D affordance)", async () => {
    mockPrisma.editBreak.findMany.mockResolvedValue([
      {
        id: "brk-1",
        scheduledPostId: "post-1",
        startedAt: new Date("2026-07-03T10:00:00Z"),
      },
    ]);
    const out = await getEditorPlanner(["creator-a"]);
    expect(out.posts[0].openBreak).toEqual({
      id: "brk-1",
      startedAt: "2026-07-03T10:00:00.000Z",
    });
  });

  it("leaves openBreak undefined when the post is not paused", async () => {
    const out = await getEditorPlanner(["creator-a"]);
    expect(out.posts[0].openBreak).toBeUndefined();
    // No open breaks in the DB → we don't even issue the break query pointlessly,
    // but when the post list is non-empty we do (and it returns []).
    expect(mockPrisma.editBreak.findMany).toHaveBeenCalledTimes(1);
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

  // ── Durable revision note (owner directive 2026-07-10) — non-Ultra gap fix ──
  describe("latestRevisionNote", () => {
    it("leaves it undefined when the post has no revision events", async () => {
      const out = await getEditorPlanner(["creator-a"]);
      expect(out.posts[0].latestRevisionNote).toBeUndefined();
    });

    it("surfaces the single event's note", async () => {
      mockPrisma.postRevisionEvent.findMany.mockResolvedValue([
        { scheduledPostId: "post-1", note: "Tighten the hook" },
      ]);
      const out = await getEditorPlanner(["creator-a"]);
      expect(out.posts[0].latestRevisionNote).toBe("Tighten the hook");
    });

    it("LATEST wins across multiple events (query orders ascending; last write in the map wins)", async () => {
      mockPrisma.postRevisionEvent.findMany.mockResolvedValue([
        { scheduledPostId: "post-1", note: "First note" },
        { scheduledPostId: "post-1", note: "Second note" },
        { scheduledPostId: "post-1", note: "Third (latest) note" },
      ]);
      const out = await getEditorPlanner(["creator-a"]);
      expect(out.posts[0].latestRevisionNote).toBe("Third (latest) note");
      // The query is ordered ascending so the LAST array element is the newest.
      expect(mockPrisma.postRevisionEvent.findMany.mock.calls[0][0].orderBy).toEqual({
        createdAt: "asc",
      });
    });

    it("a later null-note event (e.g. a CREATOR self-revision) correctly OVERRIDES an earlier VA note", async () => {
      mockPrisma.postRevisionEvent.findMany.mockResolvedValue([
        { scheduledPostId: "post-1", note: "VA note from an earlier round" },
        { scheduledPostId: "post-1", note: null },
      ]);
      const out = await getEditorPlanner(["creator-a"]);
      expect(out.posts[0].latestRevisionNote).toBeNull();
    });

    it("only queries scheduledPostId IN the visible posts (IDOR-scoped, matches the openBreak query)", async () => {
      await getEditorPlanner(["creator-a"]);
      const arg = mockPrisma.postRevisionEvent.findMany.mock.calls[0][0];
      expect(arg.where).toEqual({ scheduledPostId: { in: ["post-1"] } });
    });
  });
});
