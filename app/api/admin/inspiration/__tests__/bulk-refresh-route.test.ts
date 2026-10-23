/**
 * POST /api/admin/inspiration — admin "Bulk Refresh" button.
 *
 * Regression coverage for the never-scraped-starvation defect: Postgres's
 * `ORDER BY "lastScrapedAt" ASC` puts NULLs LAST, so the plain
 * `{ lastScrapedAt: "asc" }` shape sorts a never-scraped creator (lastScrapedAt
 * === null) BEHIND every creator that had been scraped, including ones
 * scraped seconds earlier. Once the `take` window fills with already-scraped
 * rows, a never-scraped creator is never reachable by this endpoint again —
 * not "slow to get to", structurally unreachable.
 *
 * This is the same defect class PR #1102 fixed in the cron rotation
 * (worker/refresh-orchestrator-tick.ts) — that PR missed this admin-triggered
 * path, which this test locks in against reverting.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => adminAuthMock.requireAdmin(...args),
}));

const siteSettingsMock = vi.hoisted(() => ({ getSiteSettings: vi.fn() }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: (...args: unknown[]) => siteSettingsMock.getSiteSettings(...args),
}));

const scrapeQueueMock = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  scrapeQueue: { add: (...args: unknown[]) => scrapeQueueMock.add(...args) },
}));

const prismaMock = vi.hoisted(() => ({
  publicCreator: {
    findMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { POST } from "@/app/api/admin/inspiration/route";

function req() {
  return new NextRequest("http://localhost/api/admin/inspiration", {
    method: "POST",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  adminAuthMock.requireAdmin.mockResolvedValue({ error: null });
  siteSettingsMock.getSiteSettings.mockResolvedValue({
    inspirationMaxScrapePerRun: 50,
  });
  scrapeQueueMock.add.mockResolvedValue({ id: "job-1" });
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
});

describe("POST /api/admin/inspiration — Bulk Refresh creator selection", () => {
  it("orders NULLS FIRST so a never-scraped creator is reachable — the reverted plain-asc shape must fail this", async () => {
    await POST(req());

    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { platform: { not: "FACEBOOK" } },
        orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
      }),
    );

    // Explicitly assert the OLD (buggy) shape is NOT what was sent — this is
    // the exact object Postgres would interpret as NULLS LAST.
    const call = prismaMock.publicCreator.findMany.mock.calls[0][0] as {
      orderBy: unknown;
    };
    expect(call.orderBy).not.toEqual({ lastScrapedAt: "asc" });
  });

  it("passes the configured take cap through to the query", async () => {
    siteSettingsMock.getSiteSettings.mockResolvedValue({
      inspirationMaxScrapePerRun: 7,
    });

    await POST(req());

    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 7 }),
    );
  });

  it("enqueues a scrapeQueue job for each selected creator and reports the count", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { id: "c1", username: "alice" },
      { id: "c2", username: "bob" },
    ]);

    const res = await POST(req());
    const body = await res.json();

    expect(scrapeQueueMock.add).toHaveBeenCalledTimes(2);
    expect(body.queued).toBe(2);
    expect(body.creators).toEqual([
      { id: "c1", username: "alice" },
      { id: "c2", username: "bob" },
    ]);
  });

  it("returns queued: 0 with no enqueue when there are no creators to refresh", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([]);

    const res = await POST(req());
    const body = await res.json();

    expect(scrapeQueueMock.add).not.toHaveBeenCalled();
    expect(body.queued).toBe(0);
    expect(body.message).toBe("No creators to refresh");
  });
});
