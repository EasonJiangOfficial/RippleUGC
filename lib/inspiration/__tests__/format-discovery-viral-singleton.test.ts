/**
 * Integration tests for the single-video viral-format exception in
 * `discoverFormatCandidates` (lib/inspiration/format-discovery.ts).
 *
 * NOTE: the single-video viral exception is now DISABLED by default — a format
 * must be backed by 2+ posts ("don't make a format unless it's 2 or more
 * posts"). It is preserved behind the `FORMAT_ALLOW_SINGLE_VIDEO_VIRAL` env
 * flag. These exception scenarios therefore run with the flag ENABLED (set in
 * beforeEach); the final describe block asserts the DEFAULT (flag off) behavior
 * — a lone viral video produces NO candidate.
 *
 * Scenarios (mirrors the feature spec, flag ENABLED):
 *   1. viral + novel singleton  → a candidate IS produced (both the
 *      minClusterSize gate and the single-creator gate are bypassed).
 *   2. viral but structurally-duplicate → the candidate is produced, but the
 *      EXISTING dedup path (`isDuplicateOfExistingFormat`) still rejects it,
 *      so it would NOT be published (dedup is NOT weakened).
 *   3. non-viral singleton → skipped (current behavior unchanged).
 *   4. a normal ≥ minClusterSize multi-creator cluster → unchanged behavior.
 *
 * We mock prisma's `$queryRaw` to feed synthetic enriched rows and stub
 * `pickExperimentalNiches` (it would otherwise hit prisma for niche
 * centroids). The REAL `cosineSimilarity` runs so clustering math is honest.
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

// Keep the REAL cosineSimilarity (clustering correctness), stub only the
// prisma-touching pickExperimentalNiches.
vi.mock("../niche-affinity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../niche-affinity")>();
  return {
    ...actual,
    pickExperimentalNiches: pickExperimentalNichesMock,
  };
});

import {
  discoverFormatCandidates,
  isDuplicateOfExistingFormat,
  type ClusterCandidate,
} from "../format-discovery";
import { VIRAL_MIN_VIEWS } from "../viral-velocity";

const DIM = 1536;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** A 1536-dim unit-ish vector pointing mostly along axis `axis`. */
function vectorAlong(axis: number, magnitude = 1): number[] {
  const v = new Array<number>(DIM).fill(0.0001);
  v[axis % DIM] = magnitude;
  return v;
}

/** pgvector text literal `[a,b,...]`. */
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

/**
 * A real scripted talking-head transcript (~28 words). Used as the default so
 * existing viral scenarios still qualify as formats; skit scenarios pass an
 * empty/short transcript explicitly.
 */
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
    // Default to 0/0 → the engagement gate treats it as UNKNOWN and is
    // skipped, so velocity alone decides (matches most scrape rows). Tests
    // that exercise the engagement gate pass explicit counts.
    likeCount: o.likeCount ?? 0,
    commentCount: o.commentCount ?? 0,
    // Default to a real scripted transcript so a viral seed qualifies as a
    // talking-head format. Skit tests pass transcript: "" / a few words.
    transcript: o.transcript === undefined ? SCRIPTED_TRANSCRIPT : o.transcript,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  pickExperimentalNichesMock.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.count.mockResolvedValue(0);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  // The single-video viral exception is off by default — enable it so the
  // scenarios below exercise that (now opt-in) path. The final describe
  // overrides this to assert the default-off behavior.
  process.env.FORMAT_ALLOW_SINGLE_VIDEO_VIRAL = "true";
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.FORMAT_ALLOW_SINGLE_VIDEO_VIRAL;
});

describe("discoverFormatCandidates — viral singleton exception", () => {
  it("scenario 1: viral + novel singleton → produces a candidate (both gates bypassed)", async () => {
    // ONE video: way above the floor, posted recently, blowing up fast. Its
    // embedding is on its own axis so no other video clusters with it — it
    // would normally fail BOTH minClusterSize and the single-creator filter.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "viral1",
        axis: 7,
        viewCount: VIRAL_MIN_VIEWS * 5, // 500k
        hook: "I tried the new thing nobody has seen",
        creatorHandle: "solo_creator",
        postedAt: new Date(Date.now() - 5 * HOUR), // 500k in 5h → 100k/h
      }),
    ]);

    const candidates = await discoverFormatCandidates();

    expect(candidates).toHaveLength(1);
    const c = candidates[0];
    expect(c.viralSingleVideo).toBe(true);
    expect(c.videoRefs).toHaveLength(1);
    expect(c.videoRefs[0].id).toBe("viral1");
    expect(c.topVideosByViews).toHaveLength(1);
    expect(c.topVideosByViews[0].id).toBe("viral1");
    expect(c.topHooks).toEqual(["I tried the new thing nobody has seen"]);
    // Centroid of a singleton is the seed's own embedding.
    expect(c.centroid[7]).toBeCloseTo(1, 5);
  });

  it("scenario 1b: viral video inside a single-creator series → promotes the seed alone", async () => {
    // A tight cluster of 6 videos all from ONE creator (a series). The top
    // video is viral. Normally the single-creator filter drops the whole
    // cluster; the exception promotes JUST the viral seed as a singleton.
    const rows = [];
    for (let i = 0; i < 6; i++) {
      rows.push(
        rawRow({
          id: `series${i}`,
          axis: 3, // same axis → they cluster together
          viewCount: i === 0 ? VIRAL_MIN_VIEWS * 4 : 5_000,
          hook: `series episode ${i}`,
          creatorHandle: "one_and_only", // all the same creator
          postedAt: new Date(Date.now() - 6 * HOUR),
        }),
      );
    }
    prismaMock.$queryRaw.mockResolvedValueOnce(rows);

    const candidates = await discoverFormatCandidates();

    expect(candidates).toHaveLength(1);
    expect(candidates[0].viralSingleVideo).toBe(true);
    expect(candidates[0].videoRefs).toHaveLength(1);
    // The viral seed is the highest-view row (series0).
    expect(candidates[0].videoRefs[0].id).toBe("series0");
  });

  it("scenario 2: viral but structurally-duplicate → produced, then dedup still rejects it", async () => {
    // The candidate is produced (it's viral), but the existing dedup path
    // catches it via centroid cosine to an existing format → NOT published.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "viral_dup",
        axis: 2,
        viewCount: VIRAL_MIN_VIEWS * 3,
        hook: "would you rather pick A or B",
        creatorHandle: "creatorX",
        postedAt: new Date(Date.now() - 4 * HOUR),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].viralSingleVideo).toBe(true);

    // Now run the SAME dedup path the worker runs. Centroid-cosine layer (a)
    // finds an existing format within 0.9 similarity → duplicate.
    // $queryRaw call #1 inside isDuplicateOfExistingFormat = centroid lookup.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      { id: "fmt_existing_wyr", distance: 0.05 }, // similarity 0.95 ≥ 0.9
    ]);

    const dedup = await isDuplicateOfExistingFormat(candidates[0]);
    expect(dedup.duplicate).toBe(true);
    expect(dedup.reason).toContain("centroid cosine similarity");
  });

  it("scenario 3: non-viral singleton → skipped (unchanged)", async () => {
    // A lone video that does NOT meet the velocity floor: 50k views over 10
    // days = ~200/h. No cluster, not viral → dropped, no candidate.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "meh1",
        axis: 9,
        viewCount: 50_000,
        hook: "a quiet little video",
        creatorHandle: "nobody",
        postedAt: new Date(Date.now() - 10 * DAY),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("scenario 3b: lone video that is recent+high-views but SLOW → skipped", async () => {
    // Clears the floor (300k) but accumulated over 13 days ≈ 960/h, below the
    // 5k/h velocity floor → not viral → skipped.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "slowburn",
        axis: 11,
        viewCount: 300_000,
        hook: "slow burn",
        creatorHandle: "patient",
        postedAt: new Date(Date.now() - 13 * DAY),
      }),
    ]);
    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("scenario 4: normal ≥ minClusterSize multi-creator cluster → unchanged (NOT flagged viral)", async () => {
    // 5 videos on the same axis from 5 DIFFERENT creators, none individually
    // viral. This is the normal path: one multi-video candidate, not flagged
    // viralSingleVideo.
    const rows = [];
    for (let i = 0; i < 5; i++) {
      rows.push(
        rawRow({
          id: `cluster${i}`,
          axis: 4,
          viewCount: 10_000 + i * 100,
          hook: `cluster hook ${i}`,
          creatorHandle: `creator_${i}`, // distinct creators
          postedAt: new Date(Date.now() - 2 * DAY),
        }),
      );
    }
    prismaMock.$queryRaw.mockResolvedValueOnce(rows);

    const candidates = await discoverFormatCandidates();

    expect(candidates).toHaveLength(1);
    expect(candidates[0].videoRefs).toHaveLength(5);
    expect(candidates[0].viralSingleVideo).toBeUndefined();
  });

  it("does not double-count: a viral singleton claims its row so it can't re-seed", async () => {
    // Two videos on the SAME axis from the same creator, the top one viral.
    // Only ONE candidate should come out (the viral seed); the second row is
    // marked used.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "va",
        axis: 5,
        viewCount: VIRAL_MIN_VIEWS * 6,
        hook: "viral a",
        creatorHandle: "same",
        postedAt: new Date(Date.now() - 3 * HOUR),
      }),
      rawRow({
        id: "vb",
        axis: 5,
        viewCount: 1_000,
        hook: "viral b",
        creatorHandle: "same",
        postedAt: new Date(Date.now() - 3 * HOUR),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].videoRefs[0].id).toBe("va");
  });
});

describe("discoverFormatCandidates — scripted-transcript (skit) gate", () => {
  it("viral singleton with NO transcript (a skit) → NOT a format", async () => {
    // Blows up fast, but no spoken script — e.g. the protein-hack skit. A
    // single viral video is only a format if it's a scripted talking-head.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "skit1",
        axis: 14,
        viewCount: VIRAL_MIN_VIEWS * 6,
        hook: "protein hack",
        creatorHandle: "skitcreator",
        postedAt: new Date(Date.now() - 4 * HOUR),
        transcript: "", // no spoken words → skit
      }),
    ]);
    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("viral singleton with only a few words → NOT a format (below min length)", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "fewwords",
        axis: 15,
        viewCount: VIRAL_MIN_VIEWS * 6,
        hook: "protein hack",
        creatorHandle: "skitcreator2",
        postedAt: new Date(Date.now() - 4 * HOUR),
        transcript: "protein hack let's go", // 4 words → not a real script
      }),
    ]);
    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("viral singleton with a real scripted transcript → IS a format", async () => {
    // Same protein topic, but a talking-head explaining it with a full script.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "scripted1",
        axis: 16,
        viewCount: VIRAL_MIN_VIEWS * 6,
        hook: "the protein hack nobody talks about",
        creatorHandle: "explainer",
        postedAt: new Date(Date.now() - 4 * HOUR),
        // transcript defaults to SCRIPTED_TRANSCRIPT (~28 words)
      }),
    ]);
    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].viralSingleVideo).toBe(true);
  });

  it("viral skit inside a single-creator series → also rejected (both branches gated)", async () => {
    const rows = [];
    for (let i = 0; i < 6; i++) {
      rows.push(
        rawRow({
          id: `skitseries${i}`,
          axis: 17,
          viewCount: i === 0 ? VIRAL_MIN_VIEWS * 5 : 4_000,
          hook: `skit ${i}`,
          creatorHandle: "one_skitter",
          postedAt: new Date(Date.now() - 5 * HOUR),
          transcript: i === 0 ? "" : "",
        }),
      );
    }
    prismaMock.$queryRaw.mockResolvedValueOnce(rows);
    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });
});

// A small sanity check that the velocity numbers wired into the discovery
// path match the standalone helper, so the two never silently diverge.
// NOTE: discoverFormatCandidates uses the real `new Date()` internally (the
// clock cannot be injected here), so this asserts a candidate COMFORTABLY
// above the velocity floor rather than sitting exactly on it — a millisecond
// of clock drift between fixture creation and the internal read must not flip
// the verdict. Exact-boundary behaviour is covered deterministically in
// viral-velocity.test.ts with an injected `now`.
describe("threshold sanity", () => {
  it("a candidate clearly above the floor+velocity is treated as viral by discovery", async () => {
    // 500k views at 40h = 12,500/h — well above BOTH the 100k floor and the
    // 5000/h velocity floor, < 14d old. Hard literal (not derived from the
    // thresholds) so the test stays hermetic regardless of any FORMAT_VIRAL_*
    // env overrides.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "edge",
        axis: 1,
        viewCount: 500_000,
        hook: "edge of viral",
        creatorHandle: "edgey",
        postedAt: new Date(Date.now() - 40 * HOUR),
      }),
    ]);
    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].viralSingleVideo).toBe(true);
  });
});

describe("discoverFormatCandidates — MEDIUM-fix coverage (Codex review)", () => {
  it("two viral members in the SAME similarity island → only ONE candidate (island fully claimed)", async () => {
    // Both videos are viral AND highly similar (same axis). The seed (highest
    // views) is promoted; the island fix marks the whole island used so the
    // second viral member cannot re-seed a near-duplicate singleton.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "viralA",
        axis: 8,
        viewCount: VIRAL_MIN_VIEWS * 8, // 800k — seed (walked first)
        hook: "the new format",
        creatorHandle: "creatorA",
        postedAt: new Date(Date.now() - 4 * HOUR),
      }),
      rawRow({
        id: "viralB",
        axis: 8, // same axis → clusters with viralA
        viewCount: VIRAL_MIN_VIEWS * 3, // 300k — also independently viral
        hook: "the new format too",
        creatorHandle: "creatorB",
        postedAt: new Date(Date.now() - 4 * HOUR),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].viralSingleVideo).toBe(true);
    expect(candidates[0].videoRefs[0].id).toBe("viralA");
  });

  it("viral velocity but view-ONLY inflation (tiny engagement) → NOT produced", async () => {
    // 1M views in 5h (huge velocity, clears floor + recency) but only 200
    // likes / 0 comments = 0.02% engagement → engagement gate rejects it, so
    // no singleton candidate is produced.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "botfarm",
        axis: 12,
        viewCount: 1_000_000,
        hook: "suspiciously viral",
        creatorHandle: "inflated",
        postedAt: new Date(Date.now() - 5 * HOUR),
        likeCount: 200,
        commentCount: 0,
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("viral with genuine engagement → produced (engagement gate passes)", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "genuine",
        axis: 13,
        viewCount: 500_000,
        hook: "genuinely viral",
        creatorHandle: "realcreator",
        postedAt: new Date(Date.now() - 5 * HOUR),
        likeCount: 30_000, // 6% engagement
        commentCount: 2_000,
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].viralSingleVideo).toBe(true);
  });
});

describe("single-video viral formats DISABLED by default (2+ posts rule)", () => {
  beforeEach(() => {
    // Override the suite default (which enables the flag) — assert the SHIPPED
    // default: a format must be backed by 2+ posts, so single-video viral
    // formats are not produced.
    delete process.env.FORMAT_ALLOW_SINGLE_VIDEO_VIRAL;
  });

  it("a lone viral, scripted, novel video → NO candidate (needs 2+ posts)", async () => {
    // Identical fixture to scenario 1 (which produces a candidate WITH the
    // flag on). With the flag off the singleton is not promoted.
    prismaMock.$queryRaw.mockResolvedValueOnce([
      rawRow({
        id: "viral_default_off",
        axis: 21,
        viewCount: VIRAL_MIN_VIEWS * 5,
        hook: "I tried the new thing nobody has seen",
        creatorHandle: "solo_creator",
        postedAt: new Date(Date.now() - 5 * HOUR),
      }),
    ]);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("a viral seed inside a single-creator series → NO candidate either", async () => {
    const rows = [];
    for (let i = 0; i < 6; i++) {
      rows.push(
        rawRow({
          id: `defseries${i}`,
          axis: 22,
          viewCount: i === 0 ? VIRAL_MIN_VIEWS * 4 : 5_000,
          hook: `series episode ${i}`,
          creatorHandle: "one_and_only",
          postedAt: new Date(Date.now() - 6 * HOUR),
        }),
      );
    }
    prismaMock.$queryRaw.mockResolvedValueOnce(rows);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(0);
  });

  it("a normal ≥minClusterSize multi-creator cluster STILL produces a format", async () => {
    // The 2+-posts rule changes only the single-video path; real multi-creator
    // clusters are unaffected by the flag.
    const rows = [];
    for (let i = 0; i < 5; i++) {
      rows.push(
        rawRow({
          id: `defcluster${i}`,
          axis: 23,
          viewCount: 10_000 + i * 100,
          hook: `cluster hook ${i}`,
          creatorHandle: `creator_${i}`,
          postedAt: new Date(Date.now() - 2 * DAY),
        }),
      );
    }
    prismaMock.$queryRaw.mockResolvedValueOnce(rows);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].videoRefs).toHaveLength(5);
    expect(candidates[0].viralSingleVideo).toBeUndefined();
  });
});
