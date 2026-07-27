/**
 * READ-ONLY: is the bare-bucket URL backlog still BLEEDING? (#56)
 *
 * ## The question this answers, and the one it refuses to answer
 *
 * `scripts/audit-s3-url-shapes.ts` answers "how many bare-bucket rows exist
 * RIGHT NOW". That is a stock, and a stock of zero is not the same thing as a
 * producer that has stopped. On 2026-07-26 a diagnosis concluded the producer
 * was fixed because a measurement window saw no new bare rows — but the window
 * had been opened AFTER the writes ceased, so it could not have seen them
 * either way. An idle producer and a fixed producer look identical to a count.
 *
 * So this script reports a FLOW, per column:
 *
 *   - how many bare-bucket rows exist,
 *   - the NEWEST timestamp among those bare rows,
 *   - the NEWEST timestamp in the whole column's population, bare or not,
 *   - and, from those two, a verdict:
 *
 *       BLEEDING     bare rows exist and the newest one is recent
 *       CLEAN-ACTIVE zero bare rows AND the column is demonstrably being
 *                    written — the only combination that is real evidence the
 *                    producer emits CDN URLs
 *       CLEAN-IDLE   zero bare rows but NOTHING has been written recently.
 *                    Says nothing about the producer. Fails closed.
 *       STALE-BARE   bare rows exist but all are old — a backlog, not a bleed
 *
 * `CLEAN-IDLE` is the whole point. It is the state the earlier wrong diagnosis
 * read as "fixed".
 *
 * ## Column discovery is re-derived, never trusted
 *
 * The column set comes from `information_schema`, exactly like
 * `scripts/audit-s3-url-shapes.ts` — because a hand-maintained allowlist is how
 * `PublicCreator.profilePicUrl` (84 bare rows) stayed invisible to BOTH the
 * rewrite script and the lockdown precondition while both reported clean.
 * The timestamp columns are discovered the same way: this script does not
 * assume every table has `createdAt`/`updatedAt`, it asks.
 *
 * ## It is genuinely read-only
 *
 * SELECT only. No `--apply` exists, no S3 client is opened, no HTTP request is
 * made, nothing is written. Sample URLs are redacted (a previous audit put an
 * AWS access key ID from a presigned URL into an operator's scrollback).
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/probe-bare-s3-freshness.ts
 *
 *   Options:
 *     --recent-hours=N   what counts as "recent" (default 24)
 *     --allowlist-only   skip the information_schema sweep and probe only the
 *                        six known target columns. Faster; NOT sufficient for a
 *                        lockdown go/no-go, which is exactly the shortcut that
 *                        hid profilePicUrl.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import {
  BARE_CANDIDATE_LIKE,
  BARE_CANDIDATE_LIKE_OPERATOR,
  classifyMediaUrl,
  redactMediaUrlForLog,
  resolveCdnOriginOrDefault,
} from "./s3-cdn-rewrite-plan";

/** The six columns the rewrite + lockdown scripts currently cover. */
const KNOWN_TARGETS: ColumnRef[] = [
  { table: "PublicCreatorVideo", column: "thumbnailUrl" },
  { table: "TrendVideo", column: "thumbnailUrl" },
  { table: "PlatformPost", column: "mediaUrl" },
  { table: "TrendingFormatExampleVideo", column: "thumbnailUrl" },
  { table: "SapientScan", column: "videoUrl" },
  { table: "PublicCreator", column: "profilePicUrl" },
];

export interface ColumnRef {
  table: string;
  column: string;
}

/** Quote a Postgres identifier. Doubling `"` is the escape Postgres defines. */
function q(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function argValue(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

/**
 * Every text-ish column of every base table in `public`, straight from the
 * catalog. Identifiers never come from argv.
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

/**
 * Timestamp columns per table, also from the catalog. `createdAt`/`updatedAt`
 * are the Prisma convention here but nothing enforces it, so the preference
 * order is applied to whatever actually exists.
 */
async function discoverTimestampColumns(): Promise<Map<string, string[]>> {
  const rows = await prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema
       AND t.table_name = c.table_name
     WHERE c.table_schema = 'public'
       AND t.table_type = 'BASE TABLE'
       AND c.data_type LIKE 'timestamp%'
     ORDER BY c.table_name, c.column_name
  `;
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const list = out.get(r.table_name) ?? [];
    list.push(r.column_name);
    out.set(r.table_name, list);
  }
  return out;
}

/**
 * Pick the timestamp that best answers "when did this row last change".
 * `updatedAt` beats `createdAt` because a row REWRITTEN to a bare URL is a
 * bleed even though its `createdAt` is ancient.
 */
export function pickFreshnessColumns(available: readonly string[]): string[] {
  const preferred = ["updatedAt", "createdAt"];
  const chosen = preferred.filter((p) => available.includes(p));
  return chosen.length > 0 ? chosen : available.slice(0, 2);
}

export type BleedVerdict =
  | "BLEEDING"
  | "STALE-BARE"
  | "CLEAN-ACTIVE"
  | "CLEAN-IDLE"
  | "EMPTY";

/**
 * The judgement, kept pure so it can be tested without a database.
 *
 * `bareCount > 0` with a recent bare timestamp is a live bleed. Zero bare rows
 * only counts as evidence when the column was ALSO written recently — the
 * "measurement window opened after the writes stopped" trap. When we cannot
 * tell (no timestamp column at all), we return the fail-closed answer.
 */
export function verdictFor(input: {
  bareCount: number;
  totalRows: number;
  newestBare: Date | null;
  newestAny: Date | null;
  now: Date;
  recentHours: number;
}): BleedVerdict {
  const { bareCount, totalRows, newestBare, newestAny, now, recentHours } = input;
  if (totalRows === 0) return "EMPTY";
  const cutoff = now.getTime() - recentHours * 3_600_000;
  if (bareCount > 0) {
    // No usable timestamp on a table that HAS bare rows is the dangerous
    // unknown, so it reads as a bleed rather than as a stale backlog.
    if (newestBare === null) return "BLEEDING";
    return newestBare.getTime() >= cutoff ? "BLEEDING" : "STALE-BARE";
  }
  if (newestAny === null) return "CLEAN-IDLE";
  return newestAny.getTime() >= cutoff ? "CLEAN-ACTIVE" : "CLEAN-IDLE";
}

interface ColumnReport {
  ref: ColumnRef;
  totalRows: number;
  candidateRows: number;
  bareCount: number;
  alreadyCdn: number;
  otherClasses: Map<string, number>;
  newestBare: Date | null;
  newestAny: Date | null;
  freshnessColumn: string | null;
  samples: string[];
  verdict: BleedVerdict;
  error?: string;
}

/**
 * Probe one column.
 *
 * The SQL selector is `BARE_CANDIDATE_LIKE` with `ILIKE` — deliberately WIDER
 * than the JS predicate (selector ⊇ predicate), because a selector narrower
 * than the classifier silently strands rows and makes the count read clean.
 * Everything the selector returns is then classified in JS by the SAME
 * `classifyMediaUrl` the rewrite and the lockdown precondition use, so the
 * three cannot disagree.
 */
async function probeColumn(
  ref: ColumnRef,
  cdnOrigin: string,
  timestampCols: readonly string[],
  now: Date,
  recentHours: number,
): Promise<ColumnReport> {
  const { table, column } = ref;
  const freshness = pickFreshnessColumns(timestampCols);
  const freshnessColumn = freshness[0] ?? null;

  const totalRows = (
    await prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM ${q(table)} WHERE ${q(column)} IS NOT NULL AND ${q(column)} <> ''`,
    )
  )[0]?.n ?? 0;

  const newestAny = freshnessColumn
    ? (
        await prisma.$queryRawUnsafe<{ t: Date | null }[]>(
          `SELECT max(${q(freshnessColumn)}) AS t FROM ${q(table)}
            WHERE ${q(column)} IS NOT NULL AND ${q(column)} <> ''`,
        )
      )[0]?.t ?? null
    : null;

  // Fetch value + timestamp for every candidate, then classify in JS. The
  // candidate set is small in the healthy case and this is the only way the
  // classification can be guaranteed identical to the rewrite's.
  const tsSelect = freshnessColumn ? `, ${q(freshnessColumn)} AS ts` : ", NULL AS ts";
  const candidates = await prisma.$queryRawUnsafe<
    { value: string; ts: Date | null }[]
  >(
    `SELECT ${q(column)} AS value${tsSelect}
       FROM ${q(table)}
      WHERE ${q(column)} IS NOT NULL
        AND ${q(column)} ${BARE_CANDIDATE_LIKE_OPERATOR} '${BARE_CANDIDATE_LIKE}'`,
  );

  let bareCount = 0;
  let alreadyCdn = 0;
  const otherClasses = new Map<string, number>();
  let newestBare: Date | null = null;
  const samples: string[] = [];
  for (const row of candidates) {
    const cls = classifyMediaUrl(row.value, cdnOrigin).kind;
    if (cls === "rewritable") {
      bareCount += 1;
      if (row.ts && (newestBare === null || row.ts > newestBare)) newestBare = row.ts;
      if (samples.length < 3) samples.push(redactMediaUrlForLog(row.value));
    } else if (cls === "already-cdn") {
      alreadyCdn += 1;
    } else {
      otherClasses.set(cls, (otherClasses.get(cls) ?? 0) + 1);
    }
  }

  return {
    ref,
    totalRows,
    candidateRows: candidates.length,
    bareCount,
    alreadyCdn,
    otherClasses,
    newestBare,
    newestAny,
    freshnessColumn,
    samples,
    verdict: verdictFor({
      bareCount,
      totalRows,
      newestBare,
      newestAny,
      now,
      recentHours,
    }),
  };
}

function fmt(d: Date | null): string {
  return d ? d.toISOString() : "—";
}

/**
 * URLs EMBEDDED inside a larger text value.
 *
 * `scripts/audit-s3-url-shapes.ts` classifies a whole column value with
 * `new URL()`, so an email body or a log line that CONTAINS a bare-bucket URL
 * comes back `malformed` — indistinguishable, in the output, from a value that
 * has no URL in it at all. In production that hid 592 `PostLog.message` and 7
 * `EmailOutbox.htmlBody` rows behind a single reassuring word.
 *
 * It matters for the lockdown for exactly one of those: an email `<img src>`
 * is fetched by the RECIPIENT's mail client, days later, with no proxy and no
 * heal route in the path — so a bare-bucket src there is the one place a
 * private bucket produces a permanently broken image with no recovery.
 * A PostLog line is a historical record nothing fetches.
 */
export function extractEmbeddedUrls(text: string): string[] {
  // Stop at the characters that terminate a URL in HTML/quoted/log contexts.
  const re = /https?:\/\/[^\s"'<>)\\]+/gi;
  return text.match(re) ?? [];
}

/**
 * Scan the text-blob columns that hold URLs inside a larger value, and report
 * how many rows embed a BARE-BUCKET url.
 */
async function reportEmbedded(
  refs: readonly ColumnRef[],
  cdnOrigin: string,
  timestamps: Map<string, string[]>,
): Promise<void> {
  console.log("\n── embedded-URL scan (values that are not themselves URLs) ──");
  for (const ref of refs) {
    const freshness = pickFreshnessColumns(timestamps.get(ref.table) ?? [])[0] ?? null;
    const tsSelect = freshness ? `, ${q(freshness)} AS ts` : ", NULL AS ts";
    const rows = await prisma.$queryRawUnsafe<{ value: string; ts: Date | null }[]>(
      `SELECT ${q(ref.column)} AS value${tsSelect}
         FROM ${q(ref.table)}
        WHERE ${q(ref.column)} ILIKE '%amazonaws.com%'`,
    );
    let rowsWithBare = 0;
    let bareUrls = 0;
    let newestBare: Date | null = null;
    const samples: string[] = [];
    for (const row of rows) {
      let hit = false;
      for (const url of extractEmbeddedUrls(row.value ?? "")) {
        if (classifyMediaUrl(url, cdnOrigin).kind === "rewritable") {
          hit = true;
          bareUrls += 1;
          if (samples.length < 3) samples.push(redactMediaUrlForLog(url));
        }
      }
      if (hit) {
        rowsWithBare += 1;
        if (row.ts && (newestBare === null || row.ts > newestBare)) newestBare = row.ts;
      }
    }
    console.log(
      `  ${ref.table}.${ref.column}: ${rows.length} row(s) mention an AWS host; ` +
        `${rowsWithBare} EMBED a bare-bucket URL (${bareUrls} url(s)); ` +
        `newest such row: ${fmt(newestBare)}`,
    );
    for (const s of samples) console.log(`      e.g. ${s}`);
  }
}

async function main(): Promise<void> {
  const allowlistOnly = process.argv.includes("--allowlist-only");
  const recentHours = Math.max(
    1,
    Number.parseInt(argValue("recent-hours") ?? "24", 10) || 24,
  );
  // Validated, never `||` — a truthy `[SENSITIVE]` becoming the "CDN origin"
  // would classify every row as foreign and report a clean backlog.
  const cdnOrigin = resolveCdnOriginOrDefault(process.env.MEDIA_CDN_URL);
  const now = new Date();

  console.log(
    `[probe-bare-s3-freshness] READ-ONLY · cdn=${cdnOrigin} · now=${now.toISOString()} · ` +
      `recent=${recentHours}h${allowlistOnly ? " · --allowlist-only" : ""}`,
  );

  const timestampCols = await discoverTimestampColumns();

  let refs: ColumnRef[];
  if (allowlistOnly) {
    refs = KNOWN_TARGETS;
  } else {
    console.log("\n── discovering columns from information_schema ─────────────");
    const all = await discoverTextColumns();
    const byTable = new Map<string, string[]>();
    for (const c of all) {
      const list = byTable.get(c.table) ?? [];
      list.push(c.column);
      byTable.set(c.table, list);
    }
    console.log(`  ${all.length} text column(s) across ${byTable.size} table(s)`);
    // One scan per table finds which columns hold an AWS host at all.
    refs = [];
    for (const [table, columns] of byTable) {
      const selects = columns
        .map(
          (col, i) =>
            `count(*) FILTER (WHERE ${q(col)} ILIKE '%amazonaws.com%')::int AS c${i}`,
        )
        .join(", ");
      try {
        const rows = await prisma.$queryRawUnsafe<Record<string, number>[]>(
          `SELECT ${selects} FROM ${q(table)}`,
        );
        const row = rows[0] ?? {};
        columns.forEach((col, i) => {
          if ((row[`c${i}`] ?? 0) > 0) refs.push({ table, column: col });
        });
      } catch (err) {
        console.log(
          `  ! ${table}: sweep failed — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const extra = refs.filter(
      (r) => !KNOWN_TARGETS.some((k) => k.table === r.table && k.column === r.column),
    );
    console.log(
      `  ${refs.length} column(s) hold an amazonaws.com URL; ` +
        `${extra.length} outside the rewrite allowlist`,
    );
    for (const e of extra) console.log(`    << NOT in allowlist: ${e.table}.${e.column}`);
    // Always probe the allowlist too, even when a column currently has zero
    // AWS-host rows — "zero today" is exactly the state whose freshness we
    // need reported rather than assumed.
    for (const k of KNOWN_TARGETS) {
      if (!refs.some((r) => r.table === k.table && r.column === k.column)) refs.push(k);
    }
  }

  console.log("\n── per-column bleed report (nothing elided) ────────────────");
  const reports: ColumnReport[] = [];
  for (const ref of refs) {
    try {
      reports.push(
        await probeColumn(
          ref,
          cdnOrigin,
          timestampCols.get(ref.table) ?? [],
          now,
          recentHours,
        ),
      );
    } catch (err) {
      console.log(
        `  ! ${ref.table}.${ref.column}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  for (const r of reports.sort((a, b) => b.bareCount - a.bareCount)) {
    console.log(`\n  ${r.ref.table}.${r.ref.column}   [${r.verdict}]`);
    console.log(
      `      non-empty rows: ${r.totalRows}   aws-host candidates: ${r.candidateRows}`,
    );
    console.log(
      `      BARE (rewritable): ${r.bareCount}   already-cdn: ${r.alreadyCdn}` +
        (r.otherClasses.size
          ? `   other: ${[...r.otherClasses].map(([k, v]) => `${k}=${v}`).join(" ")}`
          : ""),
    );
    console.log(
      `      freshness column: ${r.freshnessColumn ?? "(none — cannot date rows)"}`,
    );
    console.log(`      newest BARE row:  ${fmt(r.newestBare)}`);
    console.log(`      newest ANY row:   ${fmt(r.newestAny)}`);
    for (const s of r.samples) console.log(`      e.g. ${s}`);
  }

  // Columns whose values are TEXT BLOBS rather than a single URL: every
  // candidate classified as `malformed` means "the whole value isn't a URL",
  // which says nothing about URLs INSIDE it.
  const blobRefs = reports
    .filter((r) => r.bareCount === 0 && (r.otherClasses.get("malformed") ?? 0) > 0)
    .map((r) => r.ref);
  if (blobRefs.length > 0) {
    await reportEmbedded(blobRefs, cdnOrigin, timestampCols);
  }

  // ── The decisive producer measurement ────────────────────────────────────
  // Everything above is a property of STORED STATE. `thumbnailMirroredAt` is
  // different: it is stamped by `thumbnailMirrorFields` / the heal paths at the
  // exact instant a durable mirror lands, i.e. the instant `getPublicUrl` ran
  // and its output was persisted. So a row mirrored in the last N hours whose
  // URL is on the CDN host is DIRECT evidence that the producer emitted a CDN
  // URL — not an inference from an absence, and immune to the "the window
  // opened after the writes stopped" trap that invalidated the earlier
  // diagnosis. A recent mirror on the BARE host would be the live bleed.
  console.log("\n── producer liveness: rows mirrored recently, by host ──────");
  const MIRROR_TABLES: { table: string; column: string }[] = [
    { table: "PlatformPost", column: "mediaUrl" },
    { table: "PublicCreatorVideo", column: "thumbnailUrl" },
    { table: "TrendVideo", column: "thumbnailUrl" },
    { table: "TrendingFormatExampleVideo", column: "thumbnailUrl" },
  ];
  const cdnHost = new URL(cdnOrigin).hostname;
  for (const t of MIRROR_TABLES) {
    try {
      const rows = await prisma.$queryRawUnsafe<
        { newest: Date | null; total: number; cdn: number; bare: number }[]
      >(
        `SELECT max("thumbnailMirroredAt") AS newest,
                count(*)::int AS total,
                count(*) FILTER (WHERE ${q(t.column)} ILIKE 'https://${cdnHost}/%')::int AS cdn,
                count(*) FILTER (WHERE ${q(t.column)} ILIKE '%amazonaws.com/%')::int AS bare
           FROM ${q(t.table)}
          WHERE "thumbnailMirroredAt" IS NOT NULL
            AND "thumbnailMirroredAt" >= now() - interval '${recentHours} hours'`,
      );
      const r = rows[0];
      console.log(
        `  ${t.table}.${t.column}: ${r?.total ?? 0} row(s) mirrored in the last ${recentHours}h ` +
          `→ cdn=${r?.cdn ?? 0} aws-host=${r?.bare ?? 0}; newest stamp ${fmt(r?.newest ?? null)}` +
          ((r?.bare ?? 0) > 0
            ? "   << LIVE BLEED: a producer is still emitting a bucket URL"
            : (r?.total ?? 0) > 0
              ? "   (producer PROVEN emitting CDN urls in this window)"
              : "   (no mirrors in window — proves nothing either way)"),
      );
    } catch (err) {
      console.log(
        `  ! ${t.table}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // The one place an embedded bare-bucket URL is not merely historical: an
  // email that has NOT been sent yet still has its `<img src>` ahead of it, and
  // a recipient's mail client has no proxy and no heal route to fall back on.
  try {
    const pending = await prisma.$queryRawUnsafe<
      { status: string; n: number; newest: Date | null }[]
    >(
      `SELECT "status", count(*)::int AS n, max("createdAt") AS newest
         FROM "EmailOutbox"
        WHERE "htmlBody" ILIKE '%amazonaws.com%'
        GROUP BY "status" ORDER BY 2 DESC`,
    );
    console.log("\n── EmailOutbox rows mentioning an AWS host, by send status ──");
    for (const r of pending) {
      console.log(
        `    ${String(r.n).padStart(5)}  status=${r.status}  newest=${fmt(r.newest)}` +
          (r.status === "PENDING"
            ? "   << UNSENT — an embedded bare-bucket <img src> here breaks AFTER lockdown"
            : "   (already sent — the image is historical, nothing new is at risk)"),
      );
    }
    if (pending.length === 0) console.log("    (none)");
  } catch (err) {
    console.log(
      `  ! EmailOutbox status check failed — ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  console.log("\n── verdict roll-up ────────────────────────────────────────");
  const byVerdict = new Map<BleedVerdict, ColumnReport[]>();
  for (const r of reports) {
    const list = byVerdict.get(r.verdict) ?? [];
    list.push(r);
    byVerdict.set(r.verdict, list);
  }
  for (const v of [
    "BLEEDING",
    "STALE-BARE",
    "CLEAN-IDLE",
    "CLEAN-ACTIVE",
    "EMPTY",
  ] as BleedVerdict[]) {
    const list = byVerdict.get(v) ?? [];
    console.log(
      `    ${String(list.length).padStart(3)}  ${v.padEnd(13)} ` +
        list.map((r) => `${r.ref.table}.${r.ref.column}`).join(", "),
    );
  }

  const bleeding = byVerdict.get("BLEEDING") ?? [];
  const idle = byVerdict.get("CLEAN-IDLE") ?? [];
  console.log(
    `\n  LOCKDOWN READINESS (data half): ` +
      (bleeding.length > 0
        ? `NO-GO — ${bleeding.length} column(s) still bleeding.`
        : idle.length > 0
          ? `INCONCLUSIVE from data alone — ${idle.length} column(s) are clean but IDLE, ` +
            `which is indistinguishable from a producer that merely paused. ` +
            `The producer-side code audit is what closes this, not another count.`
          : `data is clean AND every column is demonstrably active.`),
  );
  console.log("\n[probe-bare-s3-freshness] done — 0 rows written.\n");
}

// Only run when executed directly, so the pure helpers above are importable
// by tests without opening a Prisma connection.
if (process.argv[1] && /probe-bare-s3-freshness/.test(process.argv[1])) {
  main()
    .catch((err) => {
      console.error("[probe-bare-s3-freshness] failed:", err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
