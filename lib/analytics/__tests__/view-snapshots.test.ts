import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirst = vi.fn();
const mockCreate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postViewSnapshot: {
      findFirst: (a: unknown) => mockFindFirst(a),
      create: (a: unknown) => mockCreate(a),
    },
  },
}));

import {
  appendViewSnapshot,
  VIEW_SNAPSHOT_HEARTBEAT_MS,
} from "@/lib/analytics/view-snapshots";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("appendViewSnapshot", () => {
  it("inserts a snapshot when no prior snapshot exists (seeding)", async () => {
    mockFindFirst.mockResolvedValue(null);
    mockCreate.mockResolvedValue({ id: "snap1" });

    await appendViewSnapshot("post1", { views: 100, likes: 5, comments: 1 });

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledWith({
      data: {
        platformPostId: "post1",
        views: 100,
        likes: 5,
        comments: 1,
      },
    });
  });

  it("inserts when the view count changed since the latest snapshot", async () => {
    mockFindFirst.mockResolvedValue({
      views: 100,
      capturedAt: new Date(), // fresh, but value changed → still inserts
    });
    mockCreate.mockResolvedValue({ id: "snap2" });

    await appendViewSnapshot("post1", { views: 150 });

    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("MUTATION CHECK — skips the insert when the value is unchanged AND the latest snapshot is fresh (<20h)", async () => {
    mockFindFirst.mockResolvedValue({
      views: 100,
      capturedAt: new Date(Date.now() - 1000), // 1s ago, well under 20h
    });

    await appendViewSnapshot("post1", { views: 100 });

    // This is the load-bearing assertion: removing the dedupe guard (i.e.
    // always calling create) makes this fail.
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("inserts a heartbeat row when the value is unchanged but the latest snapshot is >=20h old", async () => {
    mockFindFirst.mockResolvedValue({
      views: 100,
      capturedAt: new Date(Date.now() - VIEW_SNAPSHOT_HEARTBEAT_MS - 1000),
    });
    mockCreate.mockResolvedValue({ id: "snap3" });

    await appendViewSnapshot("post1", { views: 100 });

    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("does NOT insert a heartbeat row when unchanged and just under the 20h boundary", async () => {
    mockFindFirst.mockResolvedValue({
      views: 100,
      capturedAt: new Date(Date.now() - VIEW_SNAPSHOT_HEARTBEAT_MS + 60_000),
    });

    await appendViewSnapshot("post1", { views: 100 });

    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("stores null for omitted likes/comments", async () => {
    mockFindFirst.mockResolvedValue(null);
    mockCreate.mockResolvedValue({ id: "snap4" });

    await appendViewSnapshot("post1", { views: 10 });

    expect(mockCreate).toHaveBeenCalledWith({
      data: {
        platformPostId: "post1",
        views: 10,
        likes: null,
        comments: null,
      },
    });
  });

  it("scopes the latest-snapshot lookup to the given platformPostId, ordered newest first", async () => {
    mockFindFirst.mockResolvedValue(null);
    mockCreate.mockResolvedValue({ id: "snap5" });

    await appendViewSnapshot("post-xyz", { views: 1 });

    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { platformPostId: "post-xyz" },
      orderBy: { capturedAt: "desc" },
      select: { views: true, capturedAt: true },
    });
  });
});
