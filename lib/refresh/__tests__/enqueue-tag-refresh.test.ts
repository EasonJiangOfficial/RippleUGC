import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyMock = vi.fn();
const getSiteSettingsMock = vi.fn();
const scrapeQueueAddMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    refreshTagOnTarget: {
      findMany: (...args: unknown[]) => findManyMock(...args),
    },
  },
}));

vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => getSiteSettingsMock(),
}));

vi.mock("@/lib/queue", () => ({
  scrapeQueue: { add: (...args: unknown[]) => scrapeQueueAddMock(...args) },
}));

import { enqueueTagRefresh } from "@/lib/refresh/enqueue-tag-refresh";

beforeEach(() => {
  vi.clearAllMocks();
  getSiteSettingsMock.mockResolvedValue({ inspirationMaxScrapePerRun: 2 });
  scrapeQueueAddMock.mockResolvedValue({ id: "job-1" });
});

describe("enqueueTagRefresh", () => {
  it("returns empty when no tagged creators", async () => {
    findManyMock.mockResolvedValueOnce([]);
    const result = await enqueueTagRefresh("tag-1");
    expect(result).toEqual({
      queued: 0,
      totalTagged: 0,
      capped: false,
      creators: [],
    });
    expect(scrapeQueueAddMock).not.toHaveBeenCalled();
  });

  it("dedupes, orders oldest-first, and enqueues up to cap", async () => {
    findManyMock.mockResolvedValueOnce([
      {
        target: {
          publicCreator: {
            id: "pc-2",
            username: "newer",
            lastScrapedAt: new Date("2026-06-02T00:00:00.000Z"),
          },
        },
      },
      {
        target: {
          publicCreator: {
            id: "pc-1",
            username: "older",
            lastScrapedAt: new Date("2026-06-01T00:00:00.000Z"),
          },
        },
      },
      {
        target: {
          publicCreator: {
            id: "pc-1",
            username: "older",
            lastScrapedAt: new Date("2026-06-01T00:00:00.000Z"),
          },
        },
      },
      {
        target: {
          publicCreator: {
            id: "pc-3",
            username: "newest",
            lastScrapedAt: new Date("2026-06-03T00:00:00.000Z"),
          },
        },
      },
    ]);

    const result = await enqueueTagRefresh("tag-1");

    expect(result.totalTagged).toBe(3);
    expect(result.queued).toBe(2);
    expect(result.capped).toBe(true);
    expect(result.creators.map((c) => c.id)).toEqual(["pc-1", "pc-2"]);
    expect(scrapeQueueAddMock).toHaveBeenCalledTimes(2);
    expect(scrapeQueueAddMock).toHaveBeenNthCalledWith(
      1,
      "tag-tag-1-pc-1",
      { creatorId: "pc-1" },
      expect.objectContaining({ jobId: expect.stringContaining("tag-tag-1-pc-1-") }),
    );
  });
});
