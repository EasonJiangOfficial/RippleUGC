/**
 * Fake Postgres for `discoverFormatCandidates` tests.
 *
 * The clustering neighbour search now runs INSIDE Postgres (pgvector `<=>`),
 * so a fixture corpus can no longer be handed to the module as one
 * `$queryRaw` result. This helper stands in for the three statements the
 * implementation issues — corpus selection, neighbour pairs, embedding
 * hydration — driven off a plain fixture array.
 *
 * Two things it models deliberately, because both are load-bearing:
 *
 *  1. **float32 accumulation.** pgvector 0.8.0's `VectorCosineSimilarity`
 *     accumulates the dot product and both norms in `float`, while
 *     `cosineSimilarity()` accumulates in float64. `cosineFloat32` reproduces
 *     that, so the fake's similarities diverge from the JS ones exactly the
 *     way production's do (measured worst case over 2,391 real pairs: 8.9e-7).
 *  2. **the tolerance band.** `perturb` lets a test push a specific pair's
 *     reported similarity across the threshold so the float64 re-check inside
 *     the implementation is provably exercised rather than incidentally right.
 *
 * `referenceClusters()` is the PRE-pgvector algorithm, transcribed verbatim
 * from the implementation this replaced. It is the equivalence oracle: the new
 * code has to produce the same clusters, with the same members, in the same
 * order.
 */
import { cosineSimilarity } from "../../niche-affinity";

export type FixtureKind = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";

export interface FixtureRow {
  kind: FixtureKind;
  id: string;
  embedding: number[];
  viewCount: number;
  hook?: string | null;
  nicheId?: string;
  creatorHandle: string;
  postedAt?: Date | null;
  likeCount?: number;
  commentCount?: number;
}

export interface FakeDbOptions {
  /**
   * Additive offset applied to the similarity the fake DB REPORTS for a pair,
   * keyed `"<aKind>:<aId>|<bKind>:<bId>"` in corpus order. Models a pgvector /
   * JavaScript disagreement.
   */
  perturb?: Record<string, number>;
  /**
   * Make the pair query claim this many rows (sparse array — never iterated)
   * so the neighbour-pair cap can be exercised without building 500k objects.
   */
  pairRowCountOverride?: number;
}

/** Key a corpus row the same way the implementation does. */
export function rowKey(kind: FixtureKind, id: string): string {
  return `${kind}:${id}`;
}

/**
 * Cosine similarity accumulated in float32 — a faithful model of pgvector's
 * `<=>` operator, which declares its accumulators as C `float`.
 */
export function cosineFloat32(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot = Math.fround(dot + Math.fround(a[i] * b[i]));
    na = Math.fround(na + Math.fround(a[i] * a[i]));
    nb = Math.fround(nb + Math.fround(b[i] * b[i]));
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom === 0) return NaN;
  return dot / denom;
}

/** pgvector literal for a vector, as `embedding::text` renders it. */
export function toVectorText(v: number[]): string {
  return `[${v.join(",")}]`;
}

/** The corpus order both statements agree on: viewCount DESC, id, kind. */
function corpusOrder(rows: FixtureRow[]): FixtureRow[] {
  return [...rows].sort(
    (a, b) =>
      b.viewCount - a.viewCount ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) ||
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
}

interface RecordedQuery {
  text: string;
  values: unknown[];
  /**
   * True when the statement was issued through the `tx` handed to the
   * `$transaction` callback, false when it went straight at the client.
   * Load-bearing: a vector read issued on `prisma` has LEFT the REPEATABLE READ
   * snapshot the corpus and pair queries were taken in, so it can see a value a
   * concurrent enrichment worker wrote afterwards — or no row at all.
   */
  inTransaction: boolean;
}

export interface FakeDb {
  /** Drop-in for `prisma.$queryRaw` / `tx.$queryRaw`. */
  queryRaw: (q: unknown) => Promise<unknown[]>;
  /** Drop-in for `prisma.$transaction(fn, opts)`. */
  transaction: (
    fn: (tx: { $queryRaw: (q: unknown) => Promise<unknown[]> }) => Promise<unknown>,
    opts?: Record<string, unknown>,
  ) => Promise<unknown>;
  /** Every statement the implementation issued, in order. */
  queries: RecordedQuery[];
  /** Options the implementation opened its transaction with. */
  transactionOptions: Record<string, unknown> | undefined;
}

/**
 * Build a fake Postgres over `rows`.
 *
 * Dispatch is on the SQL text, so a query the implementation adds without
 * teaching this helper about it fails loudly instead of silently returning [].
 */
export function createFakeDb(
  rows: FixtureRow[],
  options: FakeDbOptions = {},
): FakeDb {
  const queries: RecordedQuery[] = [];
  let transactionOptions: Record<string, unknown> | undefined;

  const run = (inTransaction: boolean) => async (q: unknown): Promise<unknown[]> => {
    const sql = q as { text?: string; values?: unknown[] };
    const text = String(sql?.text ?? "");
    const values = sql?.values ?? [];
    queries.push({ text, values, inTransaction });

    if (text.includes("set_config")) return [{ set_config: values[0] }];

    // ── Neighbour pairs (the pgvector self-join) ──
    if (text.includes("<=>")) {
      const [, , maxRows, maxDistance] = values as [
        Date,
        Date,
        number,
        number,
        number,
      ];
      if (options.pairRowCountOverride !== undefined) {
        // Sparse — the cap check reads `.length` and throws before iterating.
        return new Array(options.pairRowCountOverride);
      }
      const selected = corpusOrder(rows).slice(0, maxRows);
      const out: unknown[] = [];
      for (let i = 0; i < selected.length; i++) {
        for (let j = i + 1; j < selected.length; j++) {
          const a = selected[i];
          const b = selected[j];
          const key = `${rowKey(a.kind, a.id)}|${rowKey(b.kind, b.id)}`;
          const sim =
            cosineFloat32(a.embedding, b.embedding) +
            (options.perturb?.[key] ?? 0);
          if (!Number.isFinite(sim)) continue;
          if (1 - sim <= maxDistance) {
            out.push({
              aKind: a.kind,
              aId: a.id,
              bKind: b.kind,
              bId: b.id,
              sim,
            });
          }
        }
      }
      return out;
    }

    // ── Embedding hydration ──
    if (text.includes('"embedding"::text')) {
      const kind: FixtureKind = text.includes('"PublicCreatorVideo"')
        ? "PUBLIC_CREATOR_VIDEO"
        : "TREND_VIDEO";
      const ids = new Set(values as string[]);
      return rows
        .filter((r) => r.kind === kind && ids.has(r.id))
        .map((r) => ({ id: r.id, embedding: toVectorText(r.embedding) }));
    }

    // ── Corpus selection ──
    if (text.includes('AS "kind"')) {
      const [, , maxRows] = values as [Date, Date, number];
      return corpusOrder(rows)
        .slice(0, maxRows)
        .map((r) => ({
          kind: r.kind,
          id: r.id,
          viewCount: r.viewCount,
          hook: r.hook ?? null,
          nicheId: r.nicheId ?? "niche_finance",
          creatorHandle: r.creatorHandle,
          postedAt: r.postedAt ?? null,
          likeCount: r.likeCount ?? 0,
          commentCount: r.commentCount ?? 0,
        }));
    }

    throw new Error(`fake db: unrecognised statement:\n${text}`);
  };

  // Two distinct callables so a statement's provenance is recorded, not
  // assumed: `queryRaw` stands in for `prisma.$queryRaw` (outside any
  // snapshot), `txQueryRaw` for the `tx.$queryRaw` inside `$transaction`.
  const queryRaw = run(false);
  const txQueryRaw = run(true);

  const transaction = async (
    fn: (tx: { $queryRaw: (q: unknown) => Promise<unknown[]> }) => Promise<unknown>,
    opts?: Record<string, unknown>,
  ) => {
    transactionOptions = opts;
    return fn({ $queryRaw: txQueryRaw });
  };

  return {
    queryRaw,
    transaction,
    queries,
    get transactionOptions() {
      return transactionOptions;
    },
  };
}

/**
 * The PRE-pgvector greedy walk, transcribed from the implementation that
 * shipped before the neighbour search moved into Postgres. Everything is
 * float64 `cosineSimilarity` over the whole corpus, exactly as it was.
 *
 * Returns one `"<kind>:<id>"` list per cluster, clusters ordered biggest
 * first (stable), members in corpus order — the shape
 * `discoverFormatCandidates` must reproduce.
 */
export function referenceClusters(
  rows: FixtureRow[],
  opts: {
    cosineThreshold?: number;
    minClusterSize?: number;
    maxRows?: number;
    maxCandidates?: number;
  } = {},
): string[][] {
  const threshold = opts.cosineThreshold ?? 0.85;
  const minClusterSize = Math.max(opts.minClusterSize ?? 2, 2);
  const maxRows = opts.maxRows ?? 5000;
  const maxCandidates = opts.maxCandidates ?? 10;

  const all = corpusOrder(rows).slice(0, maxRows);
  const used = new Set<string>();
  const clusters: FixtureRow[][] = [];

  for (const seed of all) {
    if (used.has(rowKey(seed.kind, seed.id))) continue;
    const members: FixtureRow[] = [seed];
    for (const candidate of all) {
      if (candidate === seed) continue;
      if (used.has(rowKey(candidate.kind, candidate.id))) continue;
      if (cosineSimilarity(seed.embedding, candidate.embedding) >= threshold) {
        members.push(candidate);
      }
    }
    if (members.length < minClusterSize) {
      used.add(rowKey(seed.kind, seed.id));
      continue;
    }
    if (new Set(members.map((m) => m.creatorHandle)).size <= 1) {
      for (const m of members) used.add(rowKey(m.kind, m.id));
      continue;
    }
    clusters.push(members);
    for (const m of members) used.add(rowKey(m.kind, m.id));
  }

  return clusters
    .slice()
    .sort((a, b) => b.length - a.length)
    .slice(0, maxCandidates)
    .map((members) => members.map((m) => rowKey(m.kind, m.id)));
}
