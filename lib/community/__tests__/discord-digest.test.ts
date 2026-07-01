import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock prisma + every reuse helper buildCreatorDigest calls, so these tests
// exercise the digest's OWN logic (delta math, hasContent, section omission).
const { prismaMock, viewStatsMock, leaderTodosMock, selfTodosMock, roadmapMock } =
  vi.hoisted(() => ({
    prismaMock: { creatorViewSnapshot: { findFirst: vi.fn() } },
    viewStatsMock: vi.fn(),
    leaderTodosMock: vi.fn(),
    selfTodosMock: vi.fn(),
    roadmapMock: vi.fn(),
  }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/brand-view-stats", () => ({ aggregateMemberViewStats: viewStatsMock }));
vi.mock("@/lib/community/creator-todos", () => ({ getCreatorTodosForLeader: leaderTodosMock }));
vi.mock("@/lib/community/self-todos", () => ({ getSelfTodosForCreator: selfTodosMock }));
vi.mock("@/lib/community/roadmap", () => ({ getMemberRoadmapProgressForLeader: roadmapMock }));

import {
  buildCreatorDigest,
  formatDigestEmbed,
  formatCompact,
  type CreatorDigestData,
} from "@/lib/community/discord-digest";

const NOW = new Date("2026-07-01T08:00:00.000Z");
const CID = "creator1";
const BID = "brand1";

/** A view-aggregate return for our single creator. */
function agg(totalViews: number, videosPosted: number) {
  return {
    byCreator: new Map([[CID, { totalViews, videosPosted }]]),
    totalViews,
    totalVideos: videosPosted,
  };
}

/** all-time call (no `since`) returns lifetime total; windowed call returns the
 *  yesterday video count. */
function setViews(total: number, videosYesterday: number) {
  viewStatsMock.mockImplementation((_ids: string[], since?: Date) =>
    Promise.resolve(since === undefined ? agg(total, 0) : agg(0, videosYesterday)),
  );
}

function todo(status: string, title: string, completed = false) {
  return {
    id: `t-${title}`,
    title,
    description: null,
    startDate: null,
    dueDate: NOW.toISOString(),
    completedAt: completed ? NOW.toISOString() : null,
    status,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  setViews(0, 0);
  prismaMock.creatorViewSnapshot.findFirst.mockResolvedValue(null);
  leaderTodosMock.mockResolvedValue([]);
  selfTodosMock.mockResolvedValue([]);
  roadmapMock.mockResolvedValue(null);
});

describe("formatCompact", () => {
  it("formats magnitudes (1 decimal in the K range, rounds the M boundary)", () => {
    expect(formatCompact(0)).toBe("0");
    expect(formatCompact(812)).toBe("812");
    expect(formatCompact(1000)).toBe("1K");
    expect(formatCompact(3912)).toBe("3.9K");
    expect(formatCompact(4000)).toBe("4K");
    expect(formatCompact(10900)).toBe("10.9K");
    expect(formatCompact(12340)).toBe("12.3K");
    expect(formatCompact(999_999)).toBe("1M"); // rounds up into M, never "1000K"
    expect(formatCompact(1_000_000)).toBe("1M");
    expect(formatCompact(10_900_000)).toBe("10.9M");
  });
});

describe("buildCreatorDigest", () => {
  it("no prior snapshot → viewsDelta null, and a lifetime-only creator has no content", async () => {
    setViews(1000, 0);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.totalViews).toBe(1000);
    expect(d.viewsDelta).toBeNull();
    expect(d.hasContent).toBe(false);
  });

  it("prior snapshot → viewsDelta = today − prior, hasContent when gained", async () => {
    setViews(1000, 0);
    prismaMock.creatorViewSnapshot.findFirst.mockResolvedValue({ totalViews: 700 });
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.viewsDelta).toBe(300);
    expect(d.hasContent).toBe(true);
  });

  it("clamps the delta at 0 when the cumulative total dropped (deleted video)", async () => {
    setViews(500, 0);
    prismaMock.creatorViewSnapshot.findFirst.mockResolvedValue({ totalViews: 700 });
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.viewsDelta).toBe(0);
    expect(d.hasContent).toBe(false);
  });

  it("a video posted yesterday is content", async () => {
    setViews(0, 2);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.videosYesterday).toBe(2);
    expect(d.hasContent).toBe(true);
  });

  it("buckets open to-dos (due today / overdue) and ignores completed ones", async () => {
    leaderTodosMock.mockResolvedValue([todo("due", "Film a reel"), todo("overdue", "Edit bio")]);
    selfTodosMock.mockResolvedValue([todo("done", "Old task", true)]);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.dueToday).toEqual(["Film a reel"]);
    expect(d.overdueTodos).toBe(1);
    expect(d.openTodos).toBe(2);
    expect(d.hasContent).toBe(true);
  });

  it("rolls up roadmap items-left, overdue and the next incomplete step", async () => {
    roadmapMock.mockResolvedValue({
      total: 5,
      done: 2,
      overdue: 1,
      steps: [
        { title: "Week 1", completedAt: NOW.toISOString() },
        { title: "Week 2", completedAt: null },
        { title: "Week 3", completedAt: null },
      ],
    });
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.roadmap).toEqual({ itemsLeft: 3, overdue: 1, nextTitle: "Week 2" });
    expect(d.hasContent).toBe(true);
  });

  it("no published roadmap → roadmap section is null", async () => {
    roadmapMock.mockResolvedValue(null);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.roadmap).toBeNull();
  });

  it("brand scope: scopes views to the brand and returns no delta", async () => {
    setViews(1000, 0);
    // Even with a prior snapshot present, a scoped build must not read it.
    prismaMock.creatorViewSnapshot.findFirst.mockResolvedValue({ totalViews: 700 });
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW, scopeBrandId: BID });
    expect(d.viewsDelta).toBeNull();
    expect(d.totalViews).toBe(1000);
    expect(prismaMock.creatorViewSnapshot.findFirst).not.toHaveBeenCalled();
    // Both aggregate calls carried scopeBrandId as the 3rd arg.
    expect(viewStatsMock).toHaveBeenCalledWith([CID], undefined, BID);
    expect(viewStatsMock.mock.calls.every((c) => c[2] === BID)).toBe(true);
  });
});

describe("formatDigestEmbed", () => {
  const base: CreatorDigestData = {
    creatorId: CID,
    brandId: BID,
    hasContent: true,
    totalViews: 12340,
    viewsDelta: 300,
    videosYesterday: 1,
    dueToday: [],
    overdueTodos: 0,
    openTodos: 0,
    roadmap: null,
  };
  const fieldValue = (embed: ReturnType<typeof formatDigestEmbed>, name: string) =>
    embed.fields?.find((f) => f.name.includes(name))?.value;

  it("renders +delta · total and singular video wording", () => {
    const e = formatDigestEmbed(base, "Acme", NOW);
    expect(e.title).toContain("Your daily rundown");
    expect(fieldValue(e, "Views")).toBe("+300 since yesterday · 12.3K total");
    expect(fieldValue(e, "Posted")).toBe("1 video yesterday");
    expect(e.footer?.text).toContain("Acme");
  });

  it("shows total-only when there's no prior snapshot", () => {
    const e = formatDigestEmbed({ ...base, viewsDelta: null }, "Acme", NOW);
    expect(fieldValue(e, "Views")).toBe("12.3K total");
  });

  it("omits the to-dos section when nothing is open, includes it with overdue count", () => {
    expect(fieldValue(formatDigestEmbed(base, "Acme", NOW), "To-dos")).toBeUndefined();
    const e = formatDigestEmbed(
      { ...base, dueToday: ["Film a reel"], overdueTodos: 2, openTodos: 3 },
      "Acme",
      NOW,
    );
    expect(fieldValue(e, "To-dos")).toContain("• Film a reel");
    expect(fieldValue(e, "To-dos")).toContain("2 overdue");
  });

  it("omits the roadmap section unless there are items left", () => {
    expect(fieldValue(formatDigestEmbed(base, "Acme", NOW), "Roadmap")).toBeUndefined();
    const e = formatDigestEmbed(
      { ...base, roadmap: { itemsLeft: 3, overdue: 1, nextTitle: "Week 2" } },
      "Acme",
      NOW,
    );
    expect(fieldValue(e, "Roadmap")).toContain("3 steps left");
    expect(fieldValue(e, "Roadmap")).toContain("Next: Week 2");
    expect(fieldValue(e, "Roadmap")).toContain("1 overdue");
  });
});
