/**
 * Unit tests for lib/inspiration/select-errored-creators.ts — the SELECTION
 * logic that picks which public creators the re-scrape backfill targets.
 *
 * This is the heart of scripts/backfill-rescrape-errored-creators.ts: it must
 * select errored + stale creators, and EXCLUDE YouTube + healthy creators.
 * We mock the narrow prisma surface and assert both:
 *   - the resulting selected set (ids + reason labels), and
 *   - the exact where-clauses sent to Prisma (popular, non-YouTube, the
 *     errored scalar filter, and the stale `videos: none` relation filter).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Platform } from "@prisma/client";
import {
  selectErroredCreatorIds,
  baseCreatorWhere,
  DEFAULT_STALE_WINDOW_DAYS,
  type CreatorSelectorPrisma,
} from "@/lib/inspiration/select-errored-creators";

// ─── Fixtures ──────────────────────────────────────────────────────────────

interface CreatorRow {
  id: string;
  username: string;
  platform: Platform;
  scrapeError: string | null;
  lastScrapedAt: Date | null;
}

function row(overrides: Partial<CreatorRow> = {}): CreatorRow {
  return {
    id: "c1",
    username: "alice",
    platform: Platform.INSTAGRAM,
    scrapeError: null,
    lastScrapedAt: new Date("2026-05-01T00:00:00Z"),
    ...overrides,
  };
}

// ─── Prisma mock — single findMany, scripted per-call (errored, then stale) ──

const findManyMock = vi.fn();
const prismaMock: CreatorSelectorPrisma = {
  publicCreator: { findMany: findManyMock },
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("selectErroredCreatorIds", () => {
  it("selects errored creators and labels them reason=errored", async () => {
    findManyMock
      // (a) errored query
      .mockResolvedValueOnce([
        row({ id: "err1", username: "bob", scrapeError: "rapid-api 429" }),
        row({ id: "err2", username: "carol", scrapeError: "looter2 timeout" }),
      ])
      // (b) stale query
      .mockResolvedValueOnce([]);

    const selected = await selectErroredCreatorIds(prismaMock);

    expect(selected.map((c) => c.id)).toEqual(["err1", "err2"]);
    expect(selected.every((c) => c.reason === "errored")).toBe(true);
  });

  it("selects stale creators (0 recent videos) and labels them reason=stale", async () => {
    findManyMock
      .mockResolvedValueOnce([]) // errored: none
      .mockResolvedValueOnce([
        row({ id: "stale1", username: "dave", lastScrapedAt: null }),
      ]); // stale: one

    const selected = await selectErroredCreatorIds(prismaMock);

    expect(selected).toHaveLength(1);
    expect(selected[0].id).toBe("stale1");
    expect(selected[0].reason).toBe("stale");
  });

  it("unions errored + stale, errored winning the reason on overlap", async () => {
    // `dup` appears in BOTH result sets (it errored AND has no recent videos).
    // It must appear exactly once, labeled "errored" (errored takes precedence).
    findManyMock
      .mockResolvedValueOnce([
        row({ id: "dup", username: "eve", scrapeError: "boom" }),
        row({ id: "err-only", username: "frank", scrapeError: "bang" }),
      ])
      .mockResolvedValueOnce([
        row({ id: "dup", username: "eve" }),
        row({ id: "stale-only", username: "grace" }),
      ]);

    const selected = await selectErroredCreatorIds(prismaMock);

    expect(selected.map((c) => c.id)).toEqual(["dup", "err-only", "stale-only"]);
    const dup = selected.find((c) => c.id === "dup");
    expect(dup?.reason).toBe("errored");
    // No duplicate id in the output.
    expect(new Set(selected.map((c) => c.id)).size).toBe(selected.length);
  });

  it("EXCLUDES YouTube via a platform: { not: YOUTUBE } filter on BOTH queries", async () => {
    findManyMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    await selectErroredCreatorIds(prismaMock);

    expect(findManyMock).toHaveBeenCalledTimes(2);
    for (const call of findManyMock.mock.calls) {
      const where = call[0].where;
      expect(where.platform).toEqual({ not: Platform.YOUTUBE });
      expect(where.isPopular).toBe(true);
    }
    // baseCreatorWhere is the single source of truth for that filter.
    expect(baseCreatorWhere()).toEqual({
      isPopular: true,
      platform: { not: Platform.YOUTUBE },
    });
  });

  it("EXCLUDES healthy creators — a non-errored creator with recent videos is in neither query result", async () => {
    // The mock returns ONLY what each query's where-clause would match. A
    // healthy creator (scrapeError null + recent video) matches neither the
    // errored query (scrapeError: not null) nor the stale query
    // (videos: none recent), so it never appears. We assert the queries are
    // shaped to exclude it.
    findManyMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    const selected = await selectErroredCreatorIds(prismaMock);

    expect(selected).toEqual([]);

    const erroredWhere = findManyMock.mock.calls[0][0].where;
    const staleWhere = findManyMock.mock.calls[1][0].where;
    // errored query filters scrapeError: { not: null } — healthy (null) excluded.
    expect(erroredWhere.scrapeError).toEqual({ not: null });
    // stale query filters videos: { none: { postedAt >= cutoff } } — a creator
    // WITH a recent video is excluded by the `none`.
    expect(staleWhere.videos).toEqual({
      none: { postedAt: { gte: expect.any(Date) } },
    });
  });

  it("computes the stale cutoff from staleWindowDays + injected now", async () => {
    findManyMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const now = new Date("2026-06-08T00:00:00Z");

    await selectErroredCreatorIds(prismaMock, { staleWindowDays: 30, now });

    const staleWhere = findManyMock.mock.calls[1][0].where;
    const cutoff: Date = staleWhere.videos.none.postedAt.gte;
    const expected = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    expect(cutoff.getTime()).toBe(expected.getTime());
  });

  it("defaults the stale window to 30 days", async () => {
    findManyMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const now = new Date("2026-06-08T00:00:00Z");

    await selectErroredCreatorIds(prismaMock, { now });

    const staleWhere = findManyMock.mock.calls[1][0].where;
    const cutoff: Date = staleWhere.videos.none.postedAt.gte;
    const expected = new Date(
      now.getTime() - DEFAULT_STALE_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );
    expect(cutoff.getTime()).toBe(expected.getTime());
  });

  it("caps the result to --limit (applied after de-dup, errored first)", async () => {
    findManyMock
      .mockResolvedValueOnce([
        row({ id: "e1", scrapeError: "x" }),
        row({ id: "e2", scrapeError: "y" }),
      ])
      .mockResolvedValueOnce([row({ id: "s1" }), row({ id: "s2" })]);

    const selected = await selectErroredCreatorIds(prismaMock, { limit: 3 });

    expect(selected).toHaveLength(3);
    // Errored come first, so the dropped one is the last stale creator.
    expect(selected.map((c) => c.id)).toEqual(["e1", "e2", "s1"]);
  });

  it("ignores a non-positive limit (returns the full set)", async () => {
    findManyMock
      .mockResolvedValueOnce([row({ id: "e1", scrapeError: "x" })])
      .mockResolvedValueOnce([row({ id: "s1" })]);

    const selected = await selectErroredCreatorIds(prismaMock, { limit: 0 });

    expect(selected.map((c) => c.id)).toEqual(["e1", "s1"]);
  });

  it("returns an empty array when nothing is errored or stale", async () => {
    findManyMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const selected = await selectErroredCreatorIds(prismaMock);
    expect(selected).toEqual([]);
  });
});
