/**
 * Rewrite persisted bare-S3 media URLs to the CloudFront CDN host, so the
 * `auto-ugc-…` bucket can stop being publicly readable.
 *
 * WHY: `lib/storage.ts#getPublicUrl` emits `${MEDIA_CDN_URL}/${key}` when that
 * env var is set and `https://<bucket>.s3.<region>.amazonaws.com/${key}` when it
 * is NOT. Every row written while the var was unset points at the bare bucket
 * host, which is reachable today ONLY because the bucket policy carries an
 * unconditional `Allow s3:GetObject` to `Principal: "*"`. The moment that
 * statement is removed, every one of those URLs 403s. The CDN
 * (distribution E2GO4PBZIYEJN, `media.rippleugc.com`) fronts the SAME bucket
 * with the SAME keys via an OAC grant, so swapping the host — and nothing else —
 * restores the object.
 *
 * WHAT THIS DOES: for each affected (table, column), finds rows whose value is a
 * bare-bucket URL, derives the CDN URL by swapping ONLY the host (the path is
 * copied verbatim, already percent-encoded by `getPublicUrl`), HEAD-checks that
 * the CDN URL really returns 200, and only then rewrites the row.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs and HEAD requests only. It
 * writes no rows and mutates nothing in S3 or CloudFront. Read the printed
 * per-table counts, then re-run with `--apply`.
 *
 *   Dry run (default, zero writes):
 *     npx tsx scripts/rewrite-bare-s3-urls-to-cdn.ts
 *
 *   Apply:
 *     npx tsx scripts/rewrite-bare-s3-urls-to-cdn.ts --apply
 *
 *   Options:
 *     --limit=N       Cap rows processed PER TABLE (default: no cap).
 *     --table=Name    Only process this table (repeatable, e.g. --table=TrendVideo).
 *     --concurrency=N Parallel HEAD checks (default 12, max 32).
 *
 * IDEMPOTENT / RE-RUNNABLE: the selector matches ONLY bare-bucket URLs, so a row
 * already pointing at the CDN is invisible to it. A re-run after a partial run
 * simply picks up what is left. Every UPDATE is guarded on the old value
 * (`WHERE id = $2 AND col = $3`), so a row a live writer changed underneath us is
 * skipped rather than clobbered.
 *
 * NOT REWRITTEN, DELIBERATELY:
 *   - `PostLog.message` — historical audit log free-text. Rewriting log history
 *     would falsify the record of what the system actually emitted at the time.
 *   - `EmailOutbox.htmlBody` — all matching rows are status SENT; the mail has
 *     already left. Rewriting the stored copy changes nothing for the recipient.
 *   - Any value carrying `X-Amz-Signature` — that is a presigned URL, which is
 *     authenticated by SigV4 and is NOT affected by removing public read. It is
 *     also long expired. Rewriting it to a CDN path would strip the signature.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

/**
 * Every (table, column) that persists `getPublicUrl` output. Derived from a full
 * scan of all 933 text/varchar columns in the schema for `amazonaws.com`, not
 * from the call sites alone — a caller can persist through a helper.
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
];

/** Matches the virtual-hosted bare-bucket host `getPublicUrl` emits. */
const BARE_HOST_RE = /^[a-z0-9.\-]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i;
/** SQL selector for "looks like a bare-bucket URL". Narrowed again in JS. */
const BARE_LIKE = "%.s3.%.amazonaws.com/%";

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
 * The CDN origin to rewrite TO. Read straight from the env — deliberately NOT
 * via `getPublicUrl`, because `getPublicUrl` SILENTLY falls back to the bare
 * bucket host when `MEDIA_CDN_URL` is unset, which would make this script
 * "rewrite" every row to the exact URL it is trying to eliminate and report
 * success. `.env.local` on a dev machine has no MEDIA_CDN_URL, so this guard is
 * load-bearing, not theoretical.
 */
function requireCdnOrigin(): string {
  const raw = process.env.MEDIA_CDN_URL?.trim().replace(/\/+$/, "");
  if (!raw) {
    throw new Error(
      "MEDIA_CDN_URL is not set. This script rewrites rows TO that host; " +
        "without it there is nothing to rewrite to (and getPublicUrl would be " +
        "emitting bare-S3 URLs on this machine anyway). Set it and re-run.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`MEDIA_CDN_URL is not a valid absolute URL: "${raw}"`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`MEDIA_CDN_URL must be https, got "${parsed.protocol}"`);
  }
  if (BARE_HOST_RE.test(parsed.host)) {
    throw new Error(
      `MEDIA_CDN_URL points at the bare S3 host ("${parsed.host}"). That is the ` +
        "host we are migrating AWAY from — refusing to run.",
    );
  }
  return raw;
}

/**
 * Swap ONLY the host. `url.pathname` is already percent-encoded exactly as
 * `getPublicUrl` encoded it, so copying it verbatim avoids both double-encoding
 * and losing the encoding of keys with spaces / `?` / `#` (Drive imports key
 * objects by raw filename — see the comment in lib/storage.ts#getPublicUrl).
 */
function toCdnUrl(bare: string, cdnOrigin: string): string | null {
  let u: URL;
  try {
    u = new URL(bare);
  } catch {
    return null;
  }
  if (!BARE_HOST_RE.test(u.host)) return null;
  // A presigned URL is authenticated by SigV4 and unaffected by closing public
  // read; stripping its query would BREAK a URL that currently works.
  if (u.search) return null;
  if (u.pathname === "/" || u.pathname === "") return null;
  return `${cdnOrigin}${u.pathname}`;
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
  skippedPresignedOrOdd: number;
  cdnMissing: number;
  written: number;
  guardSkipped: number;
  alreadyCdn: number;
  remainingAfter: number;
}

async function processTable(
  target: { table: string; column: string; note: string },
  opts: { apply: boolean; limit?: number; concurrency: number; cdnOrigin: string },
): Promise<TableResult> {
  const { table, column } = target;
  const q = (sql: string, ...params: unknown[]) =>
    prisma.$queryRawUnsafe(sql, ...params);

  const alreadyCdnRow = (await q(
    `SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" LIKE $1`,
    `${opts.cdnOrigin}/%`,
  )) as { n: number }[];

  const rows = (await q(
    `SELECT "id"::text AS id, "${column}" AS value
       FROM "${table}"
      WHERE "${column}" LIKE $1
      ORDER BY "id"
      ${opts.limit ? `LIMIT ${Number(opts.limit)}` : ""}`,
    BARE_LIKE,
  )) as Row[];

  const result: TableResult = {
    table,
    column,
    candidates: rows.length,
    rewritable: 0,
    skippedPresignedOrOdd: 0,
    cdnMissing: 0,
    written: 0,
    guardSkipped: 0,
    alreadyCdn: alreadyCdnRow[0]?.n ?? 0,
    remainingAfter: 0,
  };

  const planned: { id: string; from: string; to: string }[] = [];
  for (const r of rows) {
    const to = toCdnUrl(r.value, opts.cdnOrigin);
    if (!to) {
      result.skippedPresignedOrOdd += 1;
      continue;
    }
    planned.push({ id: r.id, from: r.value, to });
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

  const remaining = (await q(
    `SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" LIKE $1`,
    BARE_LIKE,
  )) as { n: number }[];
  result.remainingAfter = remaining[0]?.n ?? 0;

  return result;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const cdnOrigin = requireCdnOrigin();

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
        `cdn-missing=${r.cdnMissing}  presigned/odd-skipped=${r.skippedPresignedOrOdd}  ` +
        `already-on-cdn=${r.alreadyCdn}` +
        (apply ? `  WRITTEN=${r.written}  guard-skipped=${r.guardSkipped}` : "") +
        `  bare-remaining=${r.remainingAfter}`,
    );
  }

  const sum = (k: keyof TableResult) =>
    results.reduce((a, r) => a + (r[k] as number), 0);

  console.log("\n  ── totals ─────────────────────────────────────────────");
  console.log(`  candidates ............... ${sum("candidates")}`);
  console.log(`  CDN-verified (rewritable)  ${sum("rewritable")}`);
  console.log(`  CDN missing (skipped) .... ${sum("cdnMissing")}`);
  console.log(`  presigned/odd (skipped) .. ${sum("skippedPresignedOrOdd")}`);
  console.log(`  already on CDN ........... ${sum("alreadyCdn")}`);
  if (apply) {
    console.log(`  WRITTEN .................. ${sum("written")}`);
    console.log(`  guard-skipped (raced) .... ${sum("guardSkipped")}`);
  }
  console.log(`  bare-S3 remaining ........ ${sum("remainingAfter")}`);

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
