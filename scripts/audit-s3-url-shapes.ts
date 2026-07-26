/**
 * READ-ONLY audit of every persisted S3 / CDN media URL in the database. (#56)
 *
 * ## Why this exists
 *
 * `scripts/rewrite-bare-s3-urls-to-cdn.ts` migrates a HARDCODED allowlist of
 * five (table, column) pairs. That allowlist was derived by hand, and the
 * comment on it asserts it came from "a full scan of all 933 text/varchar
 * columns" — an assertion nothing in the repo could re-check. If a sixth column
 * ever starts persisting `getPublicUrl` output, the rewrite silently misses it
 * and `scripts/lock-down-s3-public-read.ts` — which counts bare rows using the
 * SAME allowlist — reports a clean precondition anyway. The two scripts would
 * agree with each other and both be wrong.
 *
 * This script re-derives the truth from `information_schema` on every run: it
 * scans EVERY text-ish column of EVERY base table in the `public` schema, so a
 * newly-added column shows up without anyone remembering to add it anywhere.
 *
 * ## It is genuinely read-only
 *
 * SELECT only. No `--apply` flag exists. It opens no S3 client, makes no HTTP
 * request, and writes nothing.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/audit-s3-url-shapes.ts
 *
 *   Options:
 *     --shapes-only   Skip phase 1 (the schema-wide sweep) and report shapes
 *                     for the rewrite script's allowlist only. Much faster.
 *     --samples=N     Sample URLs to print per shape (default 2, max 10).
 *
 * ## Output is deliberately NOT truncated
 *
 * Every distinct URL SHAPE is printed with its exact count. A previous
 * enumeration of this backlog was piped through `head`, and the missing tail
 * produced a false "production outage" diagnosis. Completeness IS the answer
 * here, so this script prints all shape groups and never elides.
 *
 * A "shape" is `scheme://host` + the first path segment + whether the value
 * carries a query string — enough to tell a bare-bucket thumbnail from a
 * presigned URL from a foreign CDN, while collapsing the per-object key that
 * makes 14k rows look like 14k distinct problems.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import {
  classifyMediaUrl,
  redactMediaUrlForLog,
  resolveCdnOriginOrDefault,
  type MediaUrlClass,
} from "./s3-cdn-rewrite-plan";

/** Substrings that make a value INTERESTING to this audit. */
const NEEDLES = ["amazonaws.com", "media.rippleugc.com"];

interface ColumnRef {
  table: string;
  column: string;
}

function argValue(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

/**
 * Every text-ish column of every base table in `public`.
 *
 * Identifiers come from `information_schema`, i.e. from Postgres's own
 * catalog, never from argv — and each is double-quoted with embedded quotes
 * doubled before interpolation, so a hostile table name cannot break out.
 */
async function discoverTextColumns(): Promise<ColumnRef[]> {
  const rows = await prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema
       AND t.table_name = c.table_name
     WHERE c.table_schema = 'public'
       AND t.table_type = 'BASE TABLE'
       AND c.data_type IN ('text', 'character varying', 'character')
     ORDER BY c.table_name, c.column_name
  `;
  return rows.map((r) => ({ table: r.table_name, column: r.column_name }));
}

/** Quote a Postgres identifier. Doubling `"` is the escape Postgres defines. */
function q(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

interface ColumnHit {
  table: string;
  column: string;
  matches: number;
}

/**
 * One pass per TABLE, not per column: a single scan computes a
 * `count(*) FILTER (...)` per candidate column. On a table with 40 text
 * columns that is 1 seq scan instead of 40.
 */
async function sweepTable(
  table: string,
  columns: string[],
): Promise<ColumnHit[]> {
  // ILIKE, not LIKE: URL hostnames are case-insensitive but Postgres LIKE is
  // not, and a row stored with an uppercase host must not read as zero here.
  const predicate = (col: string) =>
    NEEDLES.map((n) => `${q(col)} ILIKE '%${n}%'`).join(" OR ");
  const selects = columns
    .map((col, i) => `count(*) FILTER (WHERE ${predicate(col)})::int AS c${i}`)
    .join(", ");
  const rows = await prisma.$queryRawUnsafe<Record<string, number>[]>(
    `SELECT ${selects} FROM ${q(table)}`,
  );
  const row = rows[0] ?? {};
  const hits: ColumnHit[] = [];
  columns.forEach((col, i) => {
    const n = row[`c${i}`] ?? 0;
    if (n > 0) hits.push({ table, column: col, matches: n });
  });
  return hits;
}

/**
 * Collapse a URL to its shape. Unparseable values collapse to a
 * `(malformed)` bucket keyed by a short prefix so the distinct KINDS of
 * corruption stay visible without printing whole values.
 */
function shapeOf(value: string): string {
  const trimmed = value.trim();
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    const prefix = trimmed.slice(0, 24).replace(/\s+/g, " ");
    return `(malformed) ${JSON.stringify(prefix)}…`;
  }
  const firstSegment = u.pathname.split("/").filter(Boolean)[0] ?? "(root)";
  const signed = u.searchParams.has("X-Amz-Signature")
    ? " ?X-Amz-Signature=…"
    : u.search
      ? " ?<query>"
      : "";
  return `${u.protocol}//${u.host}/${firstSegment}/…${signed}`;
}

interface ShapeGroup {
  shape: string;
  rows: number;
  classes: Map<MediaUrlClass, number>;
  samples: string[];
}

async function reportShapes(
  ref: ColumnRef,
  cdnOrigin: string,
  sampleCount: number,
): Promise<{ ref: ColumnRef; total: number; groups: ShapeGroup[] }> {
  const { table, column } = ref;
  const needlePredicate = NEEDLES.map((n) => `${q(column)} ILIKE '%${n}%'`).join(
    " OR ",
  );
  // DISTINCT values with their multiplicity: two rows holding the identical
  // URL are one problem shape, and grouping in SQL keeps the transfer small.
  const rows = await prisma.$queryRawUnsafe<{ value: string; n: number }[]>(
    `SELECT ${q(column)} AS value, count(*)::int AS n
       FROM ${q(table)}
      WHERE ${q(column)} IS NOT NULL AND (${needlePredicate})
      GROUP BY 1
      ORDER BY 2 DESC`,
  );

  const byShape = new Map<string, ShapeGroup>();
  let total = 0;
  for (const r of rows) {
    total += r.n;
    const shape = shapeOf(r.value);
    let g = byShape.get(shape);
    if (!g) {
      g = { shape, rows: 0, classes: new Map(), samples: [] };
      byShape.set(shape, g);
    }
    g.rows += r.n;
    const cls = classifyMediaUrl(r.value, cdnOrigin).kind;
    g.classes.set(cls, (g.classes.get(cls) ?? 0) + r.n);
    // REDACTED, always. The first run of this script printed a presigned
    // SapientScan.videoUrl verbatim, putting an AWS access key ID and signature
    // into the operator's scrollback.
    if (g.samples.length < sampleCount) {
      g.samples.push(redactMediaUrlForLog(r.value));
    }
  }

  const groups = [...byShape.values()].sort((a, b) => b.rows - a.rows);
  return { ref, total, groups };
}

/**
 * Values in the rewrite targets that are NOT absolute http(s) URLs at all.
 * These are invisible to the rewrite script (its selector is a `LIKE` on the
 * bucket host) and are what `scripts/repair-malformed-platformpost-mediaurls.ts`
 * exists for — counted here so the lockdown decision sees them.
 */
async function countNonAbsolute(ref: ColumnRef): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n
       FROM ${q(ref.table)}
      WHERE ${q(ref.column)} IS NOT NULL
        AND ${q(ref.column)} <> ''
        AND ${q(ref.column)} NOT LIKE 'http://%'
        AND ${q(ref.column)} NOT LIKE 'https://%'`,
  );
  return rows[0]?.n ?? 0;
}

/** The rewrite script's hardcoded allowlist, restated for the fast path. */
const KNOWN_TARGETS: ColumnRef[] = [
  { table: "PublicCreatorVideo", column: "thumbnailUrl" },
  { table: "TrendVideo", column: "thumbnailUrl" },
  { table: "PlatformPost", column: "mediaUrl" },
  { table: "TrendingFormatExampleVideo", column: "thumbnailUrl" },
  { table: "SapientScan", column: "videoUrl" },
  { table: "PublicCreator", column: "profilePicUrl" },
];

async function main(): Promise<void> {
  const shapesOnly = process.argv.includes("--shapes-only");
  const sampleRaw = argValue("samples");
  const sampleCount = Math.min(
    10,
    Math.max(0, sampleRaw ? Number.parseInt(sampleRaw, 10) : 2),
  );
  // Validated, never a bare truthiness check — see resolveCdnOriginOrDefault.
  const cdnOrigin = resolveCdnOriginOrDefault(process.env.MEDIA_CDN_URL);

  console.log(
    `[audit-s3-url-shapes] READ-ONLY. cdn=${cdnOrigin}` +
      `${shapesOnly ? " · --shapes-only (allowlist columns only)" : ""}`,
  );

  let interesting: ColumnHit[];
  if (shapesOnly) {
    interesting = KNOWN_TARGETS.map((t) => ({ ...t, matches: -1 }));
  } else {
    console.log("\n── PHASE 1 · schema-wide sweep ─────────────────────────────");
    const all = await discoverTextColumns();
    const byTable = new Map<string, string[]>();
    for (const c of all) {
      const list = byTable.get(c.table) ?? [];
      list.push(c.column);
      byTable.set(c.table, list);
    }
    console.log(
      `  scanning ${all.length} text column(s) across ${byTable.size} table(s)…`,
    );
    interesting = [];
    let done = 0;
    for (const [table, columns] of byTable) {
      try {
        interesting.push(...(await sweepTable(table, columns)));
      } catch (err) {
        console.log(
          `  ! ${table}: sweep failed — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      done += 1;
      if (done % 20 === 0 || done === byTable.size) {
        process.stdout.write(
          `\r  swept ${done}/${byTable.size} table(s)` +
            (done === byTable.size ? "\n" : ""),
        );
      }
    }
    console.log(
      `\n  columns holding an S3/CDN URL: ${interesting.length} (ALL listed, nothing elided)`,
    );
    for (const h of interesting.sort((a, b) => b.matches - a.matches)) {
      const known = KNOWN_TARGETS.some(
        (t) => t.table === h.table && t.column === h.column,
      );
      console.log(
        `    ${String(h.matches).padStart(7)}  ${h.table}.${h.column}` +
          `${known ? "" : "   << NOT in the rewrite allowlist"}`,
      );
    }
    const missed = interesting.filter(
      (h) => !KNOWN_TARGETS.some((t) => t.table === h.table && t.column === h.column),
    );
    if (missed.length > 0) {
      console.log(
        `\n  NOTE: ${missed.length} column(s) above are outside the rewrite ` +
          `allowlist.\n  Check each: some (PostLog.message, EmailOutbox.htmlBody) are ` +
          `deliberately\n  excluded as historical records; a NEW one is a gap.`,
      );
    }
  }

  console.log("\n── PHASE 2 · URL shapes per column ─────────────────────────");
  const totals = new Map<MediaUrlClass, number>();
  for (const ref of interesting) {
    const { total, groups } = await reportShapes(
      { table: ref.table, column: ref.column },
      cdnOrigin,
      sampleCount,
    );
    console.log(`\n  ${ref.table}.${ref.column}  — ${total} matching row(s)`);
    for (const g of groups) {
      const classes = [...g.classes.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}=${v}`)
        .join(" ");
      console.log(`    ${String(g.rows).padStart(7)}  ${g.shape}`);
      console.log(`             classify: ${classes}`);
      for (const s of g.samples) console.log(`             e.g. ${s}`);
      for (const [k, v] of g.classes) totals.set(k, (totals.get(k) ?? 0) + v);
    }
    if (groups.length === 0) console.log("    (none)");
  }

  console.log("\n── PHASE 3 · non-absolute values in the rewrite targets ─────");
  for (const t of KNOWN_TARGETS) {
    const n = await countNonAbsolute(t);
    console.log(
      `    ${String(n).padStart(7)}  ${t.table}.${t.column} not an http(s) URL` +
        (n > 0 ? "   << invisible to the rewrite script" : ""),
    );
  }

  console.log("\n── TOTALS by classification ────────────────────────────────");
  for (const [k, v] of [...totals.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${String(v).padStart(7)}  ${k}`);
  }
  console.log("\n[audit-s3-url-shapes] done — 0 rows written.\n");
}

main()
  .catch((err) => {
    console.error("[audit-s3-url-shapes] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
