/**
 * Null out the "poisoned" TikTok `mediaUrl` values across the three
 * inspiration video tables — a legacy bug where the field was accidentally
 * set to the tiktok.com POST PAGE url instead of a real media/CDN url.
 *
 * ## How this happened
 *
 * Before the 2026-07-25 TikTok playback fix, `lib/scrape/tiktok-inspiration.ts`
 * (or an earlier ancestor of it) at some point wrote `postUrl` into `mediaUrl`
 * for TikTok rows — TikTok has never had a scrape path that captures a real
 * playable CDN url (see `lib/inspiration/media-proxy.ts`'s module doc), so
 * whatever wrote a non-null `mediaUrl` for a TikTok row used the only url it
 * had: the page. As of this fix, `mapTikTokItem`
 * (lib/scrape/tiktok-inspiration.ts) explicitly sets `mediaUrl: null` for
 * every TikTok row it produces, so this is a closed, historical bug —
 * this script cleans up its EXISTING damage, it does not need to run again.
 *
 * ## Why NULL, not re-resolve
 *
 * A directly-fetchable TikTok CDN url now exists
 * (`resolveTikTokPlayableUrl` in lib/scrape/tiktok-inspiration.ts), so
 * re-resolving each row instead of nulling it was seriously considered.
 * Nulling wins for three independent reasons:
 *
 *   1. `mediaUrl`'s only current reader is transcription — see the Prisma
 *      schema's own comment on the column ("direct video CDN URL (for
 *      transcription)") and lib/inspiration/enrich.ts /
 *      lib/inspiration/ask-links.ts / lib/inspiration/backfill-transcripts.ts /
 *      worker/trend-enrich.ts, which all gate a `transcribeFromUrl(mediaUrl)`
 *      call on `mediaUrl` being truthy. Playback (media-proxy.ts) does NOT
 *      read `mediaUrl` for TikTok at all — its "stored mediaUrl" fast path is
 *      Instagram-only, and TikTok's only route to bytes is the S3 mirror
 *      (`mirroredVideoKey`), a completely separate column this script never
 *      touches. So today a poisoned `mediaUrl` actively HURTS (silently wastes
 *      a transcription attempt against an HTML page on every enrichment pass
 *      that reaches it) and helps nothing.
 *   2. Re-resolving would cost one tiktok-api23 RapidAPI call PER ROW —
 *      thousands of calls — against the SAME daily budget the lazy playback
 *      mirror and the creator-refresh scrape share, for a field nothing
 *      currently reads for playback.
 *   3. Nulling is reversible-in-effect: `mediaUrl` was never real media to
 *      begin with, so no information is lost. A row that's actually played
 *      still mirrors correctly on first play regardless of this column.
 *
 * ## Poisoning detector
 *
 * A row is "poisoned" when `mediaUrl` is non-null AND its hostname is
 * `tiktok.com` or a `*.tiktok.com` subdomain — a real media/CDN url never
 * lives on that host. This is intentionally broader than an exact
 * `mediaUrl === postUrl` string match: a production sample (2026-07-25,
 * read-only) found 7 PublicCreatorVideo rows where `mediaUrl` was the SAME
 * post page url minus a `?utm_campaign=...&utm_source=...` query string
 * `postUrl` carried — same page, different query string, still 0% media.
 * The host check catches both shapes and nothing else.
 *
 * Read-only production sample (2026-07-25, via this repo's `.env.local`,
 * SELECT-only):
 *   - TrendVideo:                 224   TikTok rows with mediaUrl set, 224 poisoned (100%)
 *   - PublicCreatorVideo:       2,265   TikTok rows with mediaUrl set, 2,265 poisoned (100%)
 *   - TrendingFormatExampleVideo:  0    TikTok rows with mediaUrl set
 *   TOTAL: 2,489 poisoned rows found, across the 2 non-empty tables.
 * (The owner's "2,265 rows" figure matches PublicCreatorVideo alone —
 * TrendVideo's 224 poisoned rows are the same bug on a second table, found
 * while writing this script.)
 *
 * ## DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY
 * Without `--apply` this process issues SELECTs only — no UPDATE, no DELETE,
 * no external/RapidAPI calls. It prints the full breakdown and a sample of
 * affected rows per table.
 *
 *   Dry run (default, zero writes):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/null-poisoned-tiktok-mediaurls.ts
 *
 *   Apply:
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/null-poisoned-tiktok-mediaurls.ts --apply
 *
 *   Options:
 *     --limit=N   Cap rows nulled PER TABLE on --apply. Recommended for a
 *                 first --apply run (e.g. --limit=25) to spot-check the result.
 *     --verbose   Print every affected row's id, not just the first 20.
 *
 * This script was written by an executor agent per an explicit hard rule:
 * `.env.local` is the PRODUCTION database and is read-only for that agent —
 * it must never run `--apply` itself. The owner reviews and runs this.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

function argValue(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
}

/** True when `url` is non-null and lives on tiktok.com — a page, never media. */
function isPoisonedTikTokPageUrl(url: string | null): url is string {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "tiktok.com" || host.endsWith(".tiktok.com");
  } catch {
    return false;
  }
}

interface Row {
  id: string;
  mediaUrl: string | null;
  postUrl: string;
}

interface TableResult {
  table: string;
  scanned: number;
  poisoned: Row[];
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const verbose = process.argv.includes("--verbose");
  const limitRaw = argValue("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  if (limitRaw && (!Number.isFinite(limit!) || limit! <= 0)) {
    throw new Error(`--limit must be a positive integer, got "${limitRaw}"`);
  }

  console.log(
    `[null-poisoned-tiktok-mediaurls] mode: ${apply ? "APPLY (writing)" : "DRY RUN — read-only, no writes"}`,
  );

  const results: TableResult[] = [];

  // ── TrendVideo ──
  {
    const rows = await prisma.trendVideo.findMany({
      where: { platform: "TIKTOK", mediaUrl: { not: null } },
      select: { id: true, mediaUrl: true, postUrl: true },
    });
    results.push({
      table: "TrendVideo",
      scanned: rows.length,
      poisoned: rows.filter((r) => isPoisonedTikTokPageUrl(r.mediaUrl)),
    });
  }

  // ── PublicCreatorVideo (platform lives on the related PublicCreator) ──
  {
    const rows = await prisma.publicCreatorVideo.findMany({
      where: { mediaUrl: { not: null }, creator: { platform: "TIKTOK" } },
      select: { id: true, mediaUrl: true, postUrl: true },
    });
    results.push({
      table: "PublicCreatorVideo",
      scanned: rows.length,
      poisoned: rows.filter((r) => isPoisonedTikTokPageUrl(r.mediaUrl)),
    });
  }

  // ── TrendingFormatExampleVideo ──
  {
    const rows = await prisma.trendingFormatExampleVideo.findMany({
      where: { platform: "TIKTOK", mediaUrl: { not: null } },
      select: { id: true, mediaUrl: true, postUrl: true },
    });
    results.push({
      table: "TrendingFormatExampleVideo",
      scanned: rows.length,
      poisoned: rows.filter((r) => isPoisonedTikTokPageUrl(r.mediaUrl)),
    });
  }

  console.log("");
  console.log("──────── SCAN RESULT ────────");
  let totalPoisoned = 0;
  for (const r of results) {
    console.log(
      `${r.table.padEnd(28)} scanned=${r.scanned}  poisoned=${r.poisoned.length}` +
        (r.scanned > r.poisoned.length
          ? `  (${r.scanned - r.poisoned.length} non-tiktok.com mediaUrl left untouched)`
          : ""),
    );
    totalPoisoned += r.poisoned.length;
  }
  console.log(`TOTAL poisoned rows: ${totalPoisoned}`);

  console.log("");
  console.log("sample poisoned rows:");
  for (const r of results) {
    if (r.poisoned.length === 0) continue;
    console.log(`  ${r.table}:`);
    for (const row of r.poisoned.slice(0, verbose ? r.poisoned.length : 5)) {
      console.log(`    ${row.id}  mediaUrl=${row.mediaUrl}`);
    }
  }

  if (!apply) {
    console.log("");
    console.log(
      `[null-poisoned-tiktok-mediaurls] DRY RUN complete — 0 rows written.\n` +
        `Re-run with --apply to set mediaUrl = null on these ${totalPoisoned} row(s).`,
    );
    return;
  }

  // ── Apply ──
  console.log("");
  console.log("──────── APPLYING ────────");
  let updated = 0;
  for (const r of results) {
    const targets = limit ? r.poisoned.slice(0, limit) : r.poisoned;
    if (targets.length === 0) continue;
    const ids = targets.map((row) => row.id);
    let count = 0;
    if (r.table === "TrendVideo") {
      ({ count } = await prisma.trendVideo.updateMany({
        where: { id: { in: ids } },
        data: { mediaUrl: null },
      }));
    } else if (r.table === "PublicCreatorVideo") {
      ({ count } = await prisma.publicCreatorVideo.updateMany({
        where: { id: { in: ids } },
        data: { mediaUrl: null },
      }));
    } else {
      ({ count } = await prisma.trendingFormatExampleVideo.updateMany({
        where: { id: { in: ids } },
        data: { mediaUrl: null },
      }));
    }
    console.log(`${r.table.padEnd(28)} nulled=${count}`);
    updated += count;
  }

  console.log("");
  console.log(`[null-poisoned-tiktok-mediaurls] APPLY complete — ${updated} row(s) nulled.`);
}

main()
  .catch((err) => {
    console.error(
      "[null-poisoned-tiktok-mediaurls] fatal:",
      err instanceof Error ? err.message : err,
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
