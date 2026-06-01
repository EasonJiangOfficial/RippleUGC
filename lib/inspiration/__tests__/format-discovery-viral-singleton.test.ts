/**
 * Tests for the format-discovery cluster contract in `discoverFormatCandidates`
 * (lib/inspiration/format-discovery.ts).
 *
 * The single-video viral-velocity exception was REMOVED: a lone trending video
 * is never promoted to a format, no matter how many views it has. A format now
 * requires a MINIMUM of 2 similar videos from 2+ distinct creators (the greedy
 * cluster path; `minClusterSize` defaults to 2). These tests pin that contract:
 *   - a single video → never a candidate (even huge views + scripted script).
 *   - a single-creator cluster → never a candidate (a series, not a format).
 *   - 2 similar videos from 2 different creators → a candidate (the min).
 *   - the old `FORMAT_ALLOW_SINGLE_VIDEO_VIRAL` env flag has no effect anymore.
 *
 * We mock prisma's `$queryRaw` to feed synthetic enriched rows and stub
 * `pickExperimentalNiches`. The REAL `cosineSimilarity` runs so clustering
 * math is honest.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const { prismaMock, pickExperimentalNichesMock } = vi.hoisted(() => ({
  pickExperimentalNichesMock: vi.fn(),
  prismaMock: {
    $queryRaw: vi.fn(),
    trendVideo: { findMany: vi.fn().mockResolvedValue([]) },
    publicCreatorVideo: { findMany: vi.fn().mockResolvedValue([]) },
    trendingFormatExampleVideo: { findMany: vi.fn().mockResolvedValue([]) },
    trendingFormat: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("../niche-affinity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../niche-affinity")>();
  return {
    ...actual,
    pickExperimentalNiches: pickExperimentalNichesMock,
  };
});

import { discoverFormatCandidates } from "../format-discovery";
import { VIRAL_MIN_VIEWS } from "../viral-velocity";

const DIM = 1536;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function vectorAlong(axis: number, magnitude = 1): number[] {
  const v = new Array<number>(DIM).fill(0.0001);
  v[axis % DIM] = magnitude;
  return v;
}

function toLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}

interface RawRowOpts {
  id: string;
  axis: number;
  viewCount: number;
  hook: string;
  creatorHandle: string;
  postedAt: Date | null;
  nicheId?: string;
  kind?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";
  likeCount?: number;
  commentCount?: number;
  transcript?: string | null;
}

const SCRIPTED_TRANSCRIPT =
  "Here is the one thing nobody tells you about this trick — I tested it every single day for a month and the results completely changed my routine.";

function rawRow(o: RawRowOpts) {
  return {
    kind: o.kind ?? "TREND_VIDEO",
    id: o.id,
    embedding: toLiteral(vectorAlong(o.axis)),
    viewCount: o.viewCount,
    hook: o.hook,
    nicheId: o.nicheId ?? "niche_finance",
    creatorHandle: o.creatorHandle,
    postedAt: o.postedAt,
    likeCount: o.likeCount ?? 0,
    commentCount: o.commentCount ?? 0,
    transcript: o.transcript === undefined ? SCRIPTED_TRANSCRIPT : o.transcript,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  pickExperimentalNichesMock.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.count.mockResolvedValue(0);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.FORMAT_ALLOW_SINGLE_VIDEO_VIRAL;
});

describe("discoverFormatCandidates — a format needs 2+ similar videos", () => {
  it("does NOT make a format from a lone viral video (huge views + scripted)", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "viral1",
        axis: 7,
        viewCount: VIRAL_MIN_VIEWS * 50, // wildly viral
        hook: "I tried the new thing nobody has seen",
        creatorHandle: "solo_creator",
        postedAt: new Date(Date.now() - 2 * HOUR),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("ignores the removed FORMAT_ALLOW_SINGLE_VIDEO_VIRAL flag entirely", async () => {
    // The env override used to re-enable single-video formats. It's gone now —
    // a lone viral video stays excluded even with the flag set.
    process.env.FORMAT_ALLOW_SINGLE_VIDEO_VIRAL = "true";
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "viral_flag",
        axis: 8,
        viewCount: VIRAL_MIN_VIEWS * 50,
        hook: "still not a format",
        creatorHandle: "solo_creator",
        postedAt: new Date(Date.now() - 2 * HOUR),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("does NOT make a format from a single-creator cluster (a series)", async () => {
    // 6 similar videos, all from ONE creator → a series, not a replicated format.
    const rows = Array.from({ length: 6 }, (_, i) =>
      rawRow({
        id: `series${i}`,
        axis: 3,
        viewCount: i === 0 ? VIRAL_MIN_VIEWS * 4 : 5_000,
        hook: `series episode ${i}`,
        creatorHandle: "one_and_only",
        postedAt: new Date(Date.now() - 6 * HOUR),
      }),
    );
    prismaMock.$queryRaw.mockResolvedValueOnce(rows);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("MAKES a format from 2 similar videos by 2 different creators (the minimum)", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "a",
        axis: 4,
        viewCount: 40_000,
        hook: "would you rather",
        creatorHandle: "creatorA",
        postedAt: new Date(Date.now() - 2 * DAY),
      }),
      rawRow({
        id: "b",
        axis: 4, // same axis → similar
        viewCount: 30_000,
        hook: "would you rather pt 2",
        creatorHandle: "creatorB", // DIFFERENT creator
        postedAt: new Date(Date.now() - 1 * DAY),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].videoRefs).toHaveLength(2);
    expect(candidates[0].viralSingleVideo).toBeFalsy();
  });

  it("MAKES a format from a 5-video multi-creator cluster", async () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      rawRow({
        id: `cluster${i}`,
        axis: 5,
        viewCount: 10_000 + i * 100,
        hook: `cluster hook ${i}`,
        creatorHandle: `creator_${i}`, // distinct creators
        postedAt: new Date(Date.now() - 2 * DAY),
      }),
    );
    prismaMock.$queryRaw.mockResolvedValueOnce(rows);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].videoRefs).toHaveLength(5);
  });

  it("does NOT cluster dissimilar videos (below the cosine threshold)", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "x",
        axis: 10,
        viewCount: 40_000,
        hook: "topic A",
        creatorHandle: "creatorA",
        postedAt: new Date(Date.now() - 2 * DAY),
      }),
      rawRow({
        id: "y",
        axis: 900, // far-apart axis → not similar
        viewCount: 40_000,
        hook: "topic B",
        creatorHandle: "creatorB",
        postedAt: new Date(Date.now() - 2 * DAY),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    // Each is a lone video in its own neighbourhood → neither is a format.
    expect(candidates).toHaveLength(0);
  });
});
