/**
 * Rewrite persisted bare-S3 media URLs to the CloudFront CDN host, so the
 * `auto-ugc-…` bucket can stop being publicly readable.
 *
 * WHY: `lib/storage-url.ts#getPublicUrl` emits `${MEDIA_CDN_URL}/${key}` when
 * that env var is set and `https://<bucket>.s3.<region>.amazonaws.com/${key}`
 * when it is NOT. Every row written while the var was unset points at the bare
 * bucket host, which is reachable today ONLY because the bucket policy carries
 * an unconditional `Allow s3:GetObject` to `Principal: "*"`. The moment that
 * statement is removed, every one of those URLs 403s. The CDN
 * (distribution E2GO4PBZIYEJN, `media.rippleugc.com`) fronts the SAME bucket
 * with the SAME keys via an OAC grant, so swapping the host — and nothing else —
 * restores the object.
 *
 * WHAT THIS DOES: for each affected (table, column), finds rows whose value
 * could be a bare-bucket URL, classifies each one with
 * `scripts/s3-cdn-rewrite-plan.ts#classifyMediaUrl` (pure, unit-tested),
 * HEAD-checks that the derived CDN URL really returns 200, and only then
 * rewrites the row.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs and HEAD requests only. It
 * writes no rows and mutates nothing in S3 or CloudFront. Read the printed
 * per-table counts, then re-run with `--apply`.
 *
 *   Dry run (zero writes) — `--dry-run` is the default, and passing it
 *   explicitly is encouraged so the transcript says what was run:
 *     MEDIA_CDN_URL="https://media.rippleugc.com" DOTENV_CONFIG_PATH=.env.local \
 *       npx tsx scripts/rewrite-bare-s3-urls-to-cdn.ts --dry-run
 *
 *   Apply:
 *     …same… --apply
 *
 *   Passing both `--dry-run` and `--apply` is a hard error, never a precedence
 *   rule — see `resolveRunMode`.
 *
 *   Options:
 *     --limit=N       Cap rows processed PER TABLE (default: no cap).
 *     --table=Name    Only process this table (repeatable, e.g. --table=TrendVideo).
 *     --concurrency=N Parallel HEAD checks (default 12, max 32).
 *
 * `MEDIA_CDN_URL` has to be passed EXPLICITLY on a dev machine — `.env.local`
 * does not contain it — and the script refuses to run without it rather than
 * "rewriting" every row to the bare-bucket host it is trying to eliminate.
 *
 * IDEMPOTENT / RE-RUNNABLE: a row already pointing at the CDN classifies as
 * `already-cdn` and is never touched, so re-running is a fixed point (asserted
 * directly in `scripts/__tests__/s3-cdn-rewrite-plan.test.ts`). A re-run after a
 * partial run simply picks up what is left. Every UPDATE is guarded on the old
 * value (`WHERE id = v.id AND col = v.old_value`), so a row a live writer
 * changed underneath us is skipped rather than clobbered.
 *
 * NOT REWRITTEN, DELIBERATELY:
 *   - `PostLog.message` — historical audit log free-text. Rewriting log history
 *     would falsify the record of what the system actually emitted at the time.
 *   - `EmailOutbox.htmlBody` — all matching rows are status SENT; the mail has
 *     already left. Rewriting the stored copy changes nothing for the recipient.
 *   - Any value carrying `X-Amz-Signature` — that is a presigned URL, which is
 *     authenticated by SigV4 and is NOT affected by removing public read. It is
 *     also long expired. Rewriting it to a CDN path would strip the signature.
 *
 * To re-verify that the (table, column) allowlist below is still COMPLETE, run
 * `scripts/audit-s3-url-shapes.ts` — it re-derives the answer from
 * `information_schema` instead of trusting the hardcoded list.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import {
  BARE_CANDIDATE_LIKE,
  BARE_CANDIDATE_LIKE_OPERATOR,
  classifyMediaUrl,
  resolveRunMode,
  validateCdnOrigin,
  type MediaUrlClass,
} from "./s3-cdn-rewrite-plan";

/**
 * Every (table, column) that persists `getPublicUrl` output. Derived from a full
 * scan of all text/varchar columns in the schema for `amazonaws.com`, not from
 * the call sites alone — a caller can persist through a helper.
 *
 * Table/column names are interpolated into SQL, so this list is a CLOSED,
 * hardcoded allowlist; no value here ever comes from argv or the database.
 */
const TARGETS: { table: string; column: string; note: string }[] = [
  {
    table: "PublicCreatorVideo",
    column: "thumbnailUrl",
    note: "inspiration/ mirrored creator thumbnails (lib/inspiration/thumbnail-mirror.ts)",
  },
  {
    table: "TrendVideo",
    column: "thumbnailUrl",
    note: "inspiration/ mirrored trend thumbnails (lib/inspiration/thumbnail-mirror.ts)",
  },
  {
    table: "PlatformPost",
    column: "mediaUrl",
    note: "thumbs/ + <userId>/ post media (worker/index.ts, backfill-platform-post-mints.ts)",
  },
  {
    table: "TrendingFormatExampleVideo",
    column: "thumbnailUrl",
    note: "inspiration/ trending-format example thumbnails",
  },
  {
    table: "SapientScan",
    column: "videoUrl",
    note: "sapient/ + thumbs/ scan sources",
  },
  {
    table: "PublicCreator",
    column: "profilePicUrl",
    note:
      "inspiration/ mirrored creator AVATARS (lib/scrape/public-creator-profile-sync.ts). " +
      "ADDED 2026-07-26 — this column was MISSING from the allowlist and held 84 " +
      "bare-bucket rows that scripts/audit-s3-url-shapes.ts found by scanning " +
      "information_schema. They would have 403ed on lockdown while both this script " +
      "and the lockdown precondition reported a clean backlog.",
  },
];

interface Row {
  id: string;
  value: string;
}

function argValue(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

function argValues(name: string): string[] {
  return process.argv
    .filter((a) => a.startsWith(`--${name}=`))
    .map((a) => a.slice(name.length + 3));
}

/**
 * Per-request timeout for the CDN verification HEAD.
 *
 * Without this, a stalled connection inherits undici's 300s headers timeout, so
 * ONE bad socket parks a worker for five minutes; with the default concurrency
 * of 12, a handful of them make the whole run look permanently frozen while it
 * is technically still alive. A healthy CDN answers in ~30ms, so 10s is already
 * three orders of magnitude of headroom — anything slower is a stall, and a
 * timed-out HEAD is treated exactly like any other non-200: the row is left
 * alone, never rewritten.
 */
const HEAD_TIMEOUT_MS = 10_000;

async function head(url: string): Promise<number> {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
    });
    return res.status;
  } catch {
    return 0; // network failure OR timeout — "unverified", never rewrite
  }
}

/** Bounded-concurrency map that preserves input order. */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

interface TableResult {
  table: string;
  column: string;
  candidates: number;
  rewritable: number;
  cdnMissing: number;
  written: number;
  guardSkipped: number;
  alreadyCdn: number;
  remainingAfter: number;
  /** Per-reason breakdown of the candidate rows this run declined to rewrite. */
  skipped: Map<MediaUrlClass, number>;
}

function bump(m: Map<MediaUrlClass, number>, k: MediaUrlClass, n = 1): void {
  m.set(k, (m.get(k) ?? 0) + n);
}

/**
 * Count rows that are STILL genuinely rewritable bare-bucket URLs.
 *
 * NOT a raw `LIKE` count. `BARE_CANDIDATE_LIKE` is deliberately WIDER than the
 * predicate (see the plan module), so counting matches would permanently
 * include presigned and path-style URLs that are correct as they stand. The
 * previous version of this script counted the raw `LIKE` and would therefore
 * have exited 1 with "bare-S3 URL(s) still present" after a fully successful
 * run — printing a "do NOT remove the public bucket-policy statement yet"
 * warning that no amount of re-running could ever clear.
 *
 * Grouping by value keeps the transfer to DISTINCT urls rather than every row.
 */
async function countRemainingRewritable(
  table: string,
  column: string,
  cdnOrigin: string,
): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<{ value: string; n: number }[]>(
    `SELECT "${column}" AS value, count(*)::int AS n
       FROM "${table}"
      WHERE "${column}" ${BARE_CANDIDATE_LIKE_OPERATOR} $1
      GROUP BY 1`,
    BARE_CANDIDATE_LIKE,
  );
  let total = 0;
  for (const r of rows) {
    if (classifyMediaUrl(r.value, cdnOrigin).kind === "rewritable") total += r.n;
  }
  return total;
}

async function processTable(
  target: { table: string; column: string; note: string },
  opts: { apply: boolean; limit?: number; concurrency: number; cdnOrigin: string },
): Promise<TableResult> {
  const { table, column } = target;
  const q = (sql: string, ...params: unknown[]) =>
    prisma.$queryRawUnsafe(sql, ...params);

  const alreadyCdnRow = (await q(
    `SELECT count(*)::int AS n FROM "${table}"
      WHERE "${column}" ${BARE_CANDIDATE_LIKE_OPERATOR} $1`,
    `${opts.cdnOrigin}/%`,
  )) as { n: number }[];

  const rows = (await q(
    `SELECT "id"::text AS id, "${column}" AS value
       FROM "${table}"
      WHERE "${column}" ${BARE_CANDIDATE_LIKE_OPERATOR} $1
      ORDER BY "id"
      ${opts.limit ? `LIMIT ${Number(opts.limit)}` : ""}`,
    BARE_CANDIDATE_LIKE,
  )) as Row[];

  const result: TableResult = {
    table,
    column,
    candidates: rows.length,
    rewritable: 0,
    cdnMissing: 0,
    written: 0,
    guardSkipped: 0,
    alreadyCdn: alreadyCdnRow[0]?.n ?? 0,
    remainingAfter: 0,
    skipped: new Map(),
  };

  const planned: { id: string; from: string; to: string }[] = [];
  for (const r of rows) {
    const decision = classifyMediaUrl(r.value, opts.cdnOrigin);
    if (decision.kind !== "rewritable") {
      bump(result.skipped, decision.kind);
      continue;
    }
    planned.push({ id: r.id, from: r.value, to: decision.to });
  }

  // Verify the CDN really serves each key BEFORE rewriting. A rewrite to a 404
  // is strictly worse than the status quo, so an unverified row is left alone.
  //
  // Progress is printed as we go. This loop used to run thousands of requests
  // in total silence, which reads as a hang and got a healthy run killed
  // mid-flight — the operator has no way to tell "working" from "wedged".
  let checked = 0;
  const totalToCheck = planned.length;
  const statuses = await mapLimit(planned, opts.concurrency, async (p) => {
    const status = await head(p.to);
    checked += 1;
    if (checked % 250 === 0 || checked === totalToCheck) {
      process.stdout.write(
        `\r    verifying on CDN … ${checked}/${totalToCheck}` +
          (checked === totalToCheck ? "\n" : ""),
      );
    }
    return status;
  });
  const verified: typeof planned = [];
  const failures: { to: string; status: number }[] = [];
  planned.forEach((p, i) => {
    if (statuses[i] === 200) verified.push(p);
    else failures.push({ to: p.to, status: statuses[i] });
  });
  result.rewritable = verified.length;
  result.cdnMissing = failures.length;

  if (failures.length > 0) {
    console.log(
      `    ! ${failures.length} row(s) skipped — CDN did not return 200 (first 5):`,
    );
    for (const f of failures.slice(0, 5)) {
      console.log(`        HTTP ${f.status}  ${f.to}`);
    }
  }

  if (opts.apply) {
    // Batched writes. This used to be one round-trip PER ROW, which against a
    // remote production Postgres meant ~16,000 sequential round-trips and a
    // ~40-minute silent run for the full set. Batching to one statement per
    // chunk turns that into ~33 round-trips.
    //
    // The old-value guard is PRESERVED EXACTLY: `t."col" = v.old` is the same
    // predicate the per-row form used, just evaluated per row inside the join,
    // so a row a live writer changed underneath us still fails to match and is
    // skipped rather than clobbered. `$executeRawUnsafe` returns the number of
    // rows actually updated, which is what separates written from guard-skipped.
    //
    // 500 rows = 1,500 bind parameters, comfortably under Postgres's 65,535 cap.
    const CHUNK = 500;
    for (let i = 0; i < verified.length; i += CHUNK) {
      const chunk = verified.slice(i, i + CHUNK);
      // Only the FIRST tuple needs casts; Postgres infers the rest of the column.
      const tuples = chunk
        .map((_, j) => {
          const b = j * 3;
          return j === 0
            ? `($${b + 1}::text, $${b + 2}::text, $${b + 3}::text)`
            : `($${b + 1}, $${b + 2}, $${b + 3})`;
        })
        .join(", ");
      const params = chunk.flatMap((p) => [p.id, p.from, p.to]);
      const n = await prisma.$executeRawUnsafe(
        `UPDATE "${table}" AS t
            SET "${column}" = v.new_value
           FROM (VALUES ${tuples}) AS v(id, old_value, new_value)
          WHERE t."id" = v.id AND t."${column}" = v.old_value`,
        ...params,
      );
      result.written += n;
      result.guardSkipped += chunk.length - n;
      process.stdout.write(
        `\r    writing … ${Math.min(i + CHUNK, verified.length)}/${verified.length}` +
          (i + CHUNK >= verified.length ? "\n" : ""),
      );
    }
  }

  result.remainingAfter = await countRemainingRewritable(
    table,
    column,
    opts.cdnOrigin,
  );

  return result;
}

function formatSkips(m: Map<MediaUrlClass, number>): string {
  const entries = [...m.entries()].sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return "none";
  return entries.map(([k, v]) => `${k}=${v}`).join(" ");
}

async function main(): Promise<void> {
  const apply = resolveRunMode(process.argv) === "apply";
  const cdnOrigin = validateCdnOrigin(process.env.MEDIA_CDN_URL);

  const limitRaw = argValue("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  if (limitRaw && (!Number.isFinite(limit!) || limit! <= 0)) {
    throw new Error(`--limit must be a positive integer, got "${limitRaw}"`);
  }

  const concRaw = argValue("concurrency");
  const concurrency = concRaw ? Number.parseInt(concRaw, 10) : 12;
  if (!Number.isFinite(concurrency) || concurrency <= 0 || concurrency > 32) {
    throw new Error(`--concurrency must be 1..32, got "${concRaw}"`);
  }

  const only = argValues("table");
  const unknown = only.filter((t) => !TARGETS.some((x) => x.table === t));
  if (unknown.length > 0) {
    throw new Error(
      `--table names not in the allowlist: ${unknown.join(", ")}. ` +
        `Known: ${TARGETS.map((t) => t.table).join(", ")}`,
    );
  }
  const targets = only.length > 0 ? TARGETS.filter((t) => only.includes(t.table)) : TARGETS;

  console.log(
    `[rewrite-bare-s3-urls-to-cdn] ${
      apply ? "APPLY (writing)" : "DRY RUN — read-only, no writes"
    } · cdn=${cdnOrigin} · concurrency=${concurrency}${limit ? ` · limit=${limit}/table` : ""}`,
  );

  const results: TableResult[] = [];
  for (const t of targets) {
    console.log(`\n  ${t.table}.${t.column}  — ${t.note}`);
    const r = await processTable(t, { apply, limit, concurrency, cdnOrigin });
    results.push(r);
    console.log(
      `    candidates=${r.candidates}  cdn-verified=${r.rewritable}  ` +
        `cdn-missing=${r.cdnMissing}  already-on-cdn=${r.alreadyCdn}` +
        (apply ? `  WRITTEN=${r.written}  guard-skipped=${r.guardSkipped}` : "") +
        `  still-rewritable=${r.remainingAfter}`,
    );
    console.log(`    skipped by reason: ${formatSkips(r.skipped)}`);
  }

  const sum = (
    k: "candidates" | "rewritable" | "cdnMissing" | "written" | "guardSkipped" | "alreadyCdn" | "remainingAfter",
  ) => results.reduce((a, r) => a + r[k], 0);
  const allSkips = new Map<MediaUrlClass, number>();
  for (const r of results) for (const [k, v] of r.skipped) bump(allSkips, k, v);

  console.log("\n  ── totals ─────────────────────────────────────────────");
  console.log(`  candidates ............... ${sum("candidates")}`);
  console.log(`  CDN-verified (rewritable)  ${sum("rewritable")}`);
  console.log(`  CDN missing (skipped) .... ${sum("cdnMissing")}`);
  console.log(`  already on CDN ........... ${sum("alreadyCdn")}`);
  console.log(`  skipped by reason ........ ${formatSkips(allSkips)}`);
  if (apply) {
    console.log(`  WRITTEN .................. ${sum("written")}`);
    console.log(`  guard-skipped (raced) .... ${sum("guardSkipped")}`);
  }
  console.log(`  still rewritable ......... ${sum("remainingAfter")}`);

  if (!apply) {
    console.log(
      `\n[rewrite-bare-s3-urls-to-cdn] DRY RUN complete — 0 rows written.` +
        `\nRe-run with --apply to rewrite ${sum("rewritable")} row(s).`,
    );
    return;
  }

  const stranded = sum("remainingAfter");
  console.log(
    `\n[rewrite-bare-s3-urls-to-cdn] APPLY complete: ${sum("written")} rewritten, ` +
      `${stranded} bare-S3 URL(s) still present.`,
  );
  if (stranded > 0) {
    console.log(
      "  Bare URLs remain — do NOT remove the public bucket-policy statement yet.\n" +
        "  Re-run this script; if the count does not drop, the remaining rows have\n" +
        "  keys the CDN cannot serve and need investigating individually.",
    );
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error("[rewrite-bare-s3-urls-to-cdn] failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
