/**
 * Equivalence + payload guards for the in-Postgres neighbour search in
 * `discoverFormatCandidates` (lib/inspiration/format-discovery.ts).
 *
 * Background: the clustering walk used to pull `embedding::text` for the WHOLE
 * corpus and do the O(n^2) cosine comparison in JavaScript. On production that
 * meant a 15k-row top-N sort carrying ~35 KB per row — 37 GB of temp files over
 * 106 calls, ~350 MB per call, on a 409 MB database — plus ~175 MB of vector
 * egress per call. The neighbour search now runs inside Postgres via pgvector's
 * `<=>` operator and only cluster members are ever hydrated into JS.
 *
 * That is a rewrite of HOW neighbours are found, so these tests pin that WHAT
 * comes out is unchanged:
 *
 *   1. the clusters are identical to the pre-pgvector algorithm (same members,
 *      same order, same cluster ordering) over a fixed fixture corpus;
 *   2. pgvector's float32 arithmetic can never change a verdict, because pairs
 *      near the threshold are re-scored in float64 — proven in BOTH directions;
 *   3. the corpus statement does not project a vector, and the number of vector
 *      ROWS FETCHED (not distinct ids — a Set here would mask the duplicate
 *      hydration that actually existed) equals the number of cluster members,
 *      not the corpus size (the actual disk-IO fix, asserted by behaviour);
 *   4. neighbours are found in ONE statement — no per-seed query storm;
 *   5. every read, hydration included, happens inside the ONE snapshot, so the
 *      float64 re-check and the centroid score the vectors pgvector compared;
 *   6. a truncated adjacency list throws instead of publishing wrong formats.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, pickExperimentalNichesMock } = vi.hoisted(() => ({
  pickExperimentalNichesMock: vi.fn(),
  prismaMock: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("../niche-affinity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../niche-affinity")>();
  return { ...actual, pickExperimentalNiches: pickExperimentalNichesMock };
});

import { discoverFormatCandidates } from "../format-discovery";
import { cosineSimilarity } from "../niche-affinity";
import {
  createFakeDb,
  cosineFloat32,
  referenceClusters,
  rowKey,
  type FakeDb,
  type FixtureRow,
} from "./helpers/format-discovery-fake-db";

const DIM = 1536;

/** Deterministic PRNG so the fixture corpus is identical on every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function unitVector(seed: number): number[] {
  const next = rng(seed);
  const v = new Array<number>(DIM);
  for (let i = 0; i < DIM; i++) v[i] = next() * 2 - 1;
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / norm);
}

/**
 * Two float32 vectors whose cosine similarity is `target`: v = target*u +
 * sqrt(1 - target^2)*w with w a unit vector orthogonal to u. Rounded to float32
 * because that is what a `vector(1536)` column stores, so the fake DB and the
 * real `cosineSimilarity` read exactly the same components.
 */
function pairWithCosine(target: number, seed: number): [number[], number[]] {
  const u = unitVector(seed);
  const raw = unitVector(seed + 7919);
  const d = raw.reduce((s, x, i) => s + x * u[i], 0);
  const ortho = raw.map((x, i) => x - d * u[i]);
  const on = Math.sqrt(ortho.reduce((s, x) => s + x * x, 0));
  const w = ortho.map((x) => x / on);
  const k = Math.sqrt(1 - target * target);
  const v = u.map((x, i) => target * x + k * w[i]);
  return [u.map(Math.fround), v.map(Math.fround)];
}

/** A vector `target`-similar to `base`, reusing base's orthogonal complement. */
function nearVector(base: number[], target: number, seed: number): number[] {
  const raw = unitVector(seed);
  const d = raw.reduce((s, x, i) => s + x * base[i], 0);
  const ortho = raw.map((x, i) => x - d * base[i]);
  const on = Math.sqrt(ortho.reduce((s, x) => s + x * x, 0));
  const w = ortho.map((x) => x / on);
  const k = Math.sqrt(1 - target * target);
  return base.map((x, i) => Math.fround(target * x + k * w[i]));
}

function row(o: Partial<FixtureRow> & Pick<FixtureRow, "id" | "embedding" | "creatorHandle">): FixtureRow {
  return {
    kind: o.kind ?? "TREND_VIDEO",
    id: o.id,
    embedding: o.embedding,
    viewCount: o.viewCount ?? 1_000,
    hook: o.hook ?? `hook ${o.id}`,
    nicheId: o.nicheId ?? "niche_finance",
    creatorHandle: o.creatorHandle,
    postedAt: o.postedAt ?? new Date("2026-07-01T00:00:00Z"),
    likeCount: o.likeCount ?? 0,
    commentCount: o.commentCount ?? 0,
  };
}

function wire(db: FakeDb): void {
  prismaMock.$queryRaw.mockImplementation(db.queryRaw as never);
  prismaMock.$transaction.mockImplementation(db.transaction as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  pickExperimentalNichesMock.mockResolvedValue([]);
});

// ─── Fixture corpus ──────────────────────────────────────────────────────────
// A deliberately awkward corpus: one big multi-creator cluster, one small one,
// a single-creator series that must be rejected, two singletons, and a pair
// sitting right on the 0.85 threshold where float32 and float64 can disagree.
function buildCorpus(): FixtureRow[] {
  const clusterA = unitVector(11);
  const clusterB = unitVector(23);
  const series = unitVector(31);
  const [onThresholdL, onThresholdR] = pairWithCosine(0.85, 47);

  return [
    row({ id: "a1", embedding: clusterA, creatorHandle: "alice", viewCount: 90_000 }),
    row({ id: "a2", embedding: nearVector(clusterA, 0.97, 101), creatorHandle: "bob", viewCount: 80_000 }),
    row({ id: "a3", embedding: nearVector(clusterA, 0.93, 102), creatorHandle: "carol", viewCount: 70_000, kind: "PUBLIC_CREATOR_VIDEO" }),
    row({ id: "a4", embedding: nearVector(clusterA, 0.88, 103), creatorHandle: "alice", viewCount: 60_000 }),
    row({ id: "b1", embedding: clusterB, creatorHandle: "dave", viewCount: 55_000 }),
    row({ id: "b2", embedding: nearVector(clusterB, 0.95, 104), creatorHandle: "erin", viewCount: 54_000, kind: "PUBLIC_CREATOR_VIDEO" }),
    row({ id: "s1", embedding: series, creatorHandle: "frank", viewCount: 50_000 }),
    row({ id: "s2", embedding: nearVector(series, 0.99, 105), creatorHandle: "frank", viewCount: 49_000 }),
    row({ id: "s3", embedding: nearVector(series, 0.96, 106), creatorHandle: "frank", viewCount: 48_000 }),
    row({ id: "t1", embedding: onThresholdL, creatorHandle: "gina", viewCount: 40_000 }),
    row({ id: "t2", embedding: onThresholdR, creatorHandle: "hank", viewCount: 39_000 }),
    row({ id: "z1", embedding: unitVector(211), creatorHandle: "ivan", viewCount: 30_000 }),
    row({ id: "z2", embedding: unitVector(307), creatorHandle: "jane", viewCount: 20_000, kind: "PUBLIC_CREATOR_VIDEO" }),
    // Equal viewCount — the corpus ORDER BY breaks the tie on id, then kind.
    row({ id: "y1", embedding: nearVector(clusterB, 0.91, 107), creatorHandle: "kate", viewCount: 54_000 }),
  ];
}

describe("discoverFormatCandidates — clusters match the pre-pgvector walk", () => {
  it("returns byte-for-byte the same clusters as the in-JS cosine walk", async () => {
    const corpus = buildCorpus();
    const db = createFakeDb(corpus);
    wire(db);

    const candidates = await discoverFormatCandidates({ maxCandidates: 50 });
    const actual = candidates.map((c) =>
      c.videoRefs.map((r) => rowKey(r.kind, r.id)),
    );

    const expected = referenceClusters(corpus, { maxCandidates: 50 });

    // The oracle has to be non-trivial or this guard proves nothing.
    expect(expected.length).toBeGreaterThan(1);
    expect(expected.flat().length).toBeGreaterThan(4);
    expect(actual).toEqual(expected);
  });

  it("respects maxCandidates the same way (biggest clusters first, stable)", async () => {
    const corpus = buildCorpus();
    const db = createFakeDb(corpus);
    wire(db);

    const candidates = await discoverFormatCandidates({ maxCandidates: 1 });
    expect(candidates.map((c) => c.videoRefs.map((r) => rowKey(r.kind, r.id)))).toEqual(
      referenceClusters(corpus, { maxCandidates: 1 }),
    );
  });

  it("drops the single-creator series and keeps the multi-creator clusters", async () => {
    const corpus = buildCorpus();
    const db = createFakeDb(corpus);
    wire(db);

    const candidates = await discoverFormatCandidates({ maxCandidates: 50 });
    const allMembers = candidates.flatMap((c) => c.videoRefs.map((r) => r.id));
    expect(allMembers).not.toContain("s1");
    expect(allMembers).not.toContain("s2");
    expect(allMembers).not.toContain("s3");
    expect(allMembers).toContain("a1");
  });
});

describe("discoverFormatCandidates — float64 re-check owns the verdict", () => {
  // Two videos, two creators, comfortably similar in float64.
  function borderlineCorpus(target: number): FixtureRow[] {
    const [l, r] = pairWithCosine(target, 991);
    return [
      row({ id: "p1", embedding: l, creatorHandle: "one", viewCount: 10_000 }),
      row({ id: "p2", embedding: r, creatorHandle: "two", viewCount: 9_000 }),
    ];
  }

  it("keeps a pair Postgres reports just BELOW the threshold when float64 says otherwise", async () => {
    const corpus = borderlineCorpus(0.9);
    // Real float64 similarity is ~0.9 — unambiguously a cluster.
    expect(cosineSimilarity(corpus[0].embedding, corpus[1].embedding)).toBeGreaterThan(0.89);

    // Make the DB report 0.8495: inside the tolerance band, below 0.85.
    const reported = cosineFloat32(corpus[0].embedding, corpus[1].embedding);
    const db = createFakeDb(corpus, {
      perturb: { "TREND_VIDEO:p1|TREND_VIDEO:p2": 0.8495 - reported },
    });
    wire(db);

    const candidates = await discoverFormatCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].videoRefs.map((r) => r.id).sort()).toEqual(["p1", "p2"]);
  });

  it("drops a pair Postgres reports just ABOVE the threshold when float64 says otherwise", async () => {
    const corpus = borderlineCorpus(0.8);
    expect(cosineSimilarity(corpus[0].embedding, corpus[1].embedding)).toBeLessThan(0.81);

    // Make the DB report 0.8505: inside the tolerance band, above 0.85.
    const reported = cosineFloat32(corpus[0].embedding, corpus[1].embedding);
    const db = createFakeDb(corpus, {
      perturb: { "TREND_VIDEO:p1|TREND_VIDEO:p2": 0.8505 - reported },
    });
    wire(db);

    expect(await discoverFormatCandidates()).toHaveLength(0);
  });
});

describe("discoverFormatCandidates — the corpus vectors stay in Postgres", () => {
  it("never projects a vector (or a transcript) in the corpus statement", async () => {
    const corpus = buildCorpus();
    const db = createFakeDb(corpus);
    wire(db);
    await discoverFormatCandidates({ maxCandidates: 50 });

    const corpusStatements = db.queries.filter(
      (q) => q.text.includes('AS "kind"') && !q.text.includes("<=>"),
    );
    expect(corpusStatements).toHaveLength(1);
    // `embedding IS NOT NULL` in the WHERE is fine; PROJECTING it is the bug.
    expect(corpusStatements[0].text).not.toContain('"embedding"::text');
    expect(corpusStatements[0].text).not.toContain("subvector");
    expect(corpusStatements[0].text).not.toContain("transcript");
  });

  it("fetches each vector AT MOST ONCE, and only for cluster members", async () => {
    const corpus = buildCorpus();
    const db = createFakeDb(corpus);
    wire(db);

    const candidates = await discoverFormatCandidates({ maxCandidates: 50 });
    const memberIds = new Set(candidates.flatMap((c) => c.videoRefs.map((r) => r.id)));

    // COUNT the ids actually put to Postgres, WITH multiplicity. An earlier
    // version of this guard collected them into a Set first, which made it
    // structurally incapable of noticing duplicate hydration — and there WAS
    // duplicate hydration: the ambiguity-band endpoints are fetched to run the
    // float64 re-check, and a promoted pair's endpoints are adjacent by
    // construction, so they land in a surviving cluster and were fetched again
    // for the centroid. Distinct-id assertions pass either way; row counts do
    // not. Duplicate egress on the one path this module exists to shrink is
    // exactly the bug class worth a guard.
    const hydrationStatements = db.queries.filter((q) =>
      q.text.includes('"embedding"::text'),
    );
    const fetchedIds = hydrationStatements.flatMap((q) => q.values as string[]);
    const distinctIds = new Set(fetchedIds);

    expect(hydrationStatements.length).toBeGreaterThan(0);
    expect(
      fetchedIds.length,
      `hydration fetched ${fetchedIds.length} rows for ${distinctIds.size} ` +
        `distinct videos — some vector was pulled over the wire more than once`,
    ).toBe(distinctIds.size);

    // The corpus is strictly bigger than what we hydrate — that difference IS
    // the disk-IO fix. The fixture's one ambiguity-band pair (t1/t2) is itself
    // a surviving cluster, so the band endpoints are a subset of the members
    // and the two sets come out exactly equal here.
    expect(memberIds.size).toBeGreaterThan(0);
    expect(memberIds.size).toBeLessThan(corpus.length);
    expect([...distinctIds].sort()).toEqual([...memberIds].sort());
  });

  it("exercises the overlap that duplicate hydration would show up in", async () => {
    // The guard above only bites if the two hydration sites genuinely ask for
    // overlapping ids. Pin that they do, so it can never quietly become a
    // tautology: t1/t2 sit in the ambiguity band AND survive as a cluster.
    const corpus = buildCorpus();
    const db = createFakeDb(corpus);
    wire(db);

    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      logs.push(a.map(String).join(" "));
    });
    let candidates;
    try {
      candidates = await discoverFormatCandidates({ maxCandidates: 50 });
    } finally {
      spy.mockRestore();
    }

    const band = logs.find((l) => l.includes("ambiguity-band pairs"));
    expect(band, "no ambiguity-band pair in the fixture — guard is vacuous").toBeTruthy();
    const hydratedInBand = Number(/\((\d+) vectors hydrated/.exec(band ?? "")?.[1]);
    expect(hydratedInBand).toBeGreaterThan(0);

    const memberIds = new Set(candidates.flatMap((c) => c.videoRefs.map((r) => r.id)));
    expect(memberIds.has("t1")).toBe(true);
    expect(memberIds.has("t2")).toBe(true);
  });

  it("hydrates vectors INSIDE the snapshot that produced the pairs", async () => {
    // The pair query scores float32 similarities over the snapshot's vectors;
    // the float64 re-check and the centroid must score the SAME vectors. The
    // enrichment workers UPDATE these columns continuously
    // (lib/inspiration/enrich.ts#writeEmbedding /
    // #writePublicCreatorVideoEmbedding) and the dedupe scripts DELETE rows,
    // so a hydration issued after the transaction committed could adjudicate a
    // pair on vectors that are not the ones Postgres compared — or find no row
    // and silently drop the whole cluster.
    const corpus = buildCorpus();
    const db = createFakeDb(corpus);
    wire(db);
    await discoverFormatCandidates({ maxCandidates: 50 });

    const escaped = db.queries.filter((q) => !q.inTransaction);
    expect(
      escaped.map((q) => q.text.trim().slice(0, 120)),
      "these statements ran OUTSIDE the REPEATABLE READ snapshot",
    ).toEqual([]);
    // Non-vacuous: something really was recorded, and it really was hydration.
    expect(db.queries.length).toBeGreaterThan(3);
    expect(
      db.queries.filter((q) => q.text.includes('"embedding"::text')).length,
    ).toBeGreaterThan(0);
  });

  it("finds every neighbour in ONE pgvector statement, inside a snapshot", async () => {
    const corpus = buildCorpus();
    const db = createFakeDb(corpus);
    wire(db);
    await discoverFormatCandidates({ maxCandidates: 50 });

    const vectorStatements = db.queries.filter((q) => q.text.includes("<=>"));
    expect(vectorStatements).toHaveLength(1);
    expect(vectorStatements[0].text).toContain("subvector");

    // work_mem is raised LOCALLY (third arg true) so it reverts at commit and
    // cannot leak through the connection pooler.
    const setConfig = db.queries.filter((q) => q.text.includes("set_config"));
    expect(setConfig).toHaveLength(1);
    // Assert the MECHANISM, not the number. The exact size is sized against
    // the measured per-row tuplestore cost and is owned (with headroom floors)
    // by format-discovery-work-mem-guard.test.ts — pinning the literal here
    // just made a correct re-sizing look like a regression.
    expect(setConfig[0].values).toEqual([expect.stringMatching(/^\d+MB$/)]);
    expect(setConfig[0].text).toContain("true"); // is_local => SET LOCAL

    expect(db.transactionOptions?.isolationLevel).toBe("RepeatableRead");
  });

  it("throws rather than clustering on a truncated adjacency list", async () => {
    const db = createFakeDb(buildCorpus(), { pairRowCountOverride: 500_001 });
    wire(db);
    await expect(discoverFormatCandidates()).rejects.toThrow(
      /refusing to cluster on a truncated adjacency list/,
    );
  });
});
