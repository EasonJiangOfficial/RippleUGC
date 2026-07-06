import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetEditorProductivity = vi.hoisted(() => vi.fn());
const mockFindManyAssignment = vi.hoisted(() => vi.fn());
const mockGroupBy = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());
const mockGetEditorStudents = vi.hoisted(() => vi.fn());
const mockFindUnique = vi.hoisted(() => vi.fn());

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
    },
    brandTeamMember: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
    },
  },
}));

import { getOrgEditorsOverview, getOrgEditorDetail } from "@/lib/editor/leader-overview";

beforeEach(() => {
  vi.clearAllMocks();
});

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
  });
});
