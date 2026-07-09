import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetEditorProductivity = vi.hoisted(() => vi.fn());
const mockFindManyAssignment = vi.hoisted(() => vi.fn());
const mockGroupBy = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());
const mockGetEditorStudents = vi.hoisted(() => vi.fn());
const mockFindUnique = vi.hoisted(() => vi.fn());
const mockFindManyPost = vi.hoisted(() => vi.fn());

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

vi.mock("@/lib/editor/analytics", () => ({
  getEditorProductivity: (...args: unknown[]) => mockGetEditorProductivity(...args),
}));

vi.mock("@/lib/editor/videos", () => ({
  getEditorStudents: (...args: unknown[]) => mockGetEditorStudents(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editorAssignment: {
      findMany: (...args: unknown[]) => mockFindManyAssignment(...args),
    },
    scheduledPost: {
      groupBy: (...args: unknown[]) => mockGroupBy(...args),
      findMany: (...args: unknown[]) => mockFindManyPost(...args),
    },
    brandTeamMember: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
    },
  },
}));

import {
  getOrgEditorsOverview,
  getOrgEditorDetail,
  getOrgEditorCompletedPosts,
} from "@/lib/editor/leader-overview";

beforeEach(() => {
  vi.clearAllMocks();
  mockFindManyPost.mockResolvedValue([]); // completedPosts query default: none
});

/** A DONE ScheduledPost row shaped for VIEWER_POST_SELECT + the extras. */
function completedRow(over: Record<string, unknown> = {}) {
  return {
    id: "p1",
    userId: "c1",
    status: "SCHEDULED",
    creativePhase: "FEEDBACK",
    description: "Finished clip",
    script: null,
    scheduledAt: new Date("2026-07-03T09:00:00Z"),
    campaignId: "camp-1",
    sortOrder: 1,
    editorState: "DONE",
    editNetMs: 42 * 60_000,
    editBreakCount: 2,
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    video: {
      id: "vid-1",
      filename: "clip.mp4",
      durationSec: 30,
      storagePath: "videos/vid-1.mp4",
      thumbnailPath: "thumbs/vid-1.jpg",
    },
    campaign: { id: "camp-1", name: "Summer", color: null, brandId: null, brand: null },
    editDoneAt: new Date("2026-07-04T12:00:00Z"),
    editRevisionCount: 1,
    user: { name: "Student" },
    ...over,
  };
}

describe("getOrgEditorsOverview", () => {
  it("merges productivity with assignment counts and in-editing totals", async () => {
    mockGetEditorProductivity.mockResolvedValue([
      {
        userId: "ed1",
        name: "Ed",
        email: "ed@test.com",
        image: null,
        videosEdited: 3,
        avgEditMs: 60000,
      },
    ]);
    mockFindManyAssignment.mockResolvedValue([
      { editorUserId: "ed1", creatorUserId: "c1" },
      { editorUserId: "ed1", creatorUserId: "c2" },
    ]);
    mockGroupBy.mockResolvedValue([
      { userId: "c1", _count: { _all: 2 } },
      { userId: "c2", _count: { _all: 1 } },
    ]);

    const rows = await getOrgEditorsOverview("org1", { since: new Date(0) });
    expect(rows).toEqual([
      expect.objectContaining({
        userId: "ed1",
        assignedStudents: 2,
        inEditingNow: 3,
      }),
    ]);
  });
});

describe("getOrgEditorDetail", () => {
  it("returns null when editor is not in org", async () => {
    mockFindFirst.mockResolvedValue(null);
    const out = await getOrgEditorDetail("org1", "ed1");
    expect(out).toBeNull();
  });

  it("returns editor + assigned students", async () => {
    mockFindFirst.mockResolvedValue({ userId: "ed1" });
    mockFindManyAssignment.mockResolvedValue([{ creatorUserId: "c1" }]);
    mockGetEditorProductivity.mockResolvedValue([
      {
        userId: "ed1",
        name: "Ed",
        email: "ed@test.com",
        image: null,
        videosEdited: 1,
        avgEditMs: null,
      },
    ]);
    mockGroupBy.mockResolvedValue([]);
    mockGetEditorStudents.mockResolvedValue([
      {
        id: "c1",
        name: "Student",
        email: "s@test.com",
        image: null,
        videos: [{ id: "p1" }],
      },
    ]);

    const out = await getOrgEditorDetail("org1", "ed1");
    expect(out?.students).toHaveLength(1);
    expect(out?.students[0].inEditing).toBe(1);
    expect(out?.completedPosts).toEqual([]);
  });

  it("returns the editor's completed posts (req G drill-down)", async () => {
    mockFindFirst.mockResolvedValue({ userId: "ed1" });
    mockFindManyAssignment.mockResolvedValue([{ creatorUserId: "c1" }]);
    mockGetEditorProductivity.mockResolvedValue([
      { userId: "ed1", name: "Ed", email: "ed@test.com", image: null, videosEdited: 1, avgEditMs: null },
    ]);
    mockGroupBy.mockResolvedValue([]);
    mockGetEditorStudents.mockResolvedValue([]);
    mockFindManyPost.mockResolvedValue([completedRow()]);

    const out = await getOrgEditorDetail("org1", "ed1");
    expect(out?.completedPosts).toHaveLength(1);
    const cp = out!.completedPosts[0];
    expect(cp.editNetMs).toBe(42 * 60_000);
    expect(cp.editBreakCount).toBe(2);
    expect(cp.studentName).toBe("Student");
    expect(cp.editDoneAt).toBe("2026-07-04T12:00:00.000Z");
    expect(cp.video?.thumbnailUrl).toBe("https://cdn.example.com/thumbs/vid-1.jpg");
    // Money-safe: admins never get the raw video URL.
    expect(cp.post.video?.url).toBeNull();
  });
});

describe("getOrgEditorCompletedPosts", () => {
  it("is org+editor scoped, DONE-only, newest-first, and money-free", async () => {
    mockFindManyPost.mockResolvedValue([completedRow()]);
    const out = await getOrgEditorCompletedPosts("org1", "ed1", { since: new Date("2026-07-01") });

    const arg = mockFindManyPost.mock.calls[0][0];
    expect(arg.where.editedByUserId).toBe("ed1");
    expect(arg.where.editorState).toBe("DONE");
    // Org scope: the post's creator must be a member of THIS org.
    expect(arg.where.user).toEqual({ creatorMemberships: { some: { brandId: "org1" } } });
    expect(arg.where.editDoneAt).toEqual({ gte: new Date("2026-07-01") });
    expect(arg.orderBy).toEqual({ editDoneAt: "desc" });
    // The select never leaks hashtags / targets / accounts / pay.
    expect(arg.select.hashtags).toBeUndefined();
    expect(arg.select.targets).toBeUndefined();

    const json = JSON.stringify(out).toLowerCase();
    expect(json).not.toMatch(/hashtag|"targets"|connectedaccount|payout|"pay"/);
    expect(out[0].post.video?.url).toBeNull();
  });

  it("omits the editDoneAt filter when no `since` is given", async () => {
    await getOrgEditorCompletedPosts("org1", "ed1");
    const arg = mockFindManyPost.mock.calls[0][0];
    expect(arg.where.editDoneAt).toBeUndefined();
  });
});
