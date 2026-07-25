/**
 * One-off backfill: mirror EXISTING signed IG/TikTok CDN thumbnails into our
 * own durable storage (Bug A).
 *
 * Ground truth (DB-verified): ~3,100 `PublicCreatorVideo` rows and the
 * `TrendingFormatExampleVideo` rows store RAW signed IG/TikTok CDN URLs that
 * expire within hours. Once expired, the /api/proxy/thumbnail route 410s and
 * the card renders blank. The scrape/ingest paths now mirror at fetch time
 * (see lib/popular-creator-sync.ts + lib/inspiration/ingest.ts), but every row
 * created BEFORE that fix still holds an ephemeral URL — this script repairs
 * the existing corpus.
 *
 * What it does, per row whose `thumbnailUrl` is non-null and NOT already
 * durable (host not media.rippleugc.com and not an S3 *.amazonaws.com host):
 *   1. `mirrorThumbnailToStorage` downloads the bytes → S3 → returns a durable
 *      URL. On ANY failure (e.g. the signed URL already expired) it returns
 *      the ORIGINAL url unchanged and never throws.
 *   2. We write back ONLY when the URL actually changed (mirror succeeded).
 *      An unchanged URL means the source already expired → counted as
 *      `needsReScrape` and left as-is for the daily sync to refresh.
 *
 * Properties:
 *   - Bounded: processes in batches of BATCH_SIZE with CONCURRENCY in-flight
 *     downloads (via mirrorThumbnails) — no unbounded fan-out.
 *   - Idempotent: re-runnable. Already-durable rows are filtered out by the
 *     query AND short-circuited by mirrorThumbnails, so a second run only
 *     retries rows that are still ephemeral.
 *   - Configurable limit: cap total rows processed via LIMIT env / first arg.
 *
 * Side-effects: DB writes (thumbnailUrl updates) + S3 uploads. Does NOT enqueue
 * any jobs. Safe to re-run.
 *
 * Run once with:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-thumbnail-mirror.ts
 *   # optional total-row cap:
 *   LIMIT=500 npx dotenv -e .env.local -- npx tsx scripts/backfill-thumbnail-mirror.ts
 *   # or as the first positional arg:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-thumbnail-mirror.ts 500
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import {
  mirrorThumbnails,
  isDurableThumbnailUrl,
} from "@/lib/inspiration/thumbnail-mirror";

/** Rows pulled (and mirrored) per page. Keeps memory + S3 burst bounded. */
const BATCH_SIZE = 50;
/** Max in-flight downloads inside each batch. */
const CONCURRENCY = 5;

interface BackfillStats {
  scanned: number;
  mirrored: number;
  skippedAlreadyDurable: number;
  needsReScrape: number;
}

/** Parse a positive-integer row cap from LIMIT env or argv[2]; null = no cap. */
function parseLimit(): number | null {
  const raw = process.env.LIMIT ?? process.argv[2];
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Generic backfill for one thumbnail-bearing model. `loadPage` returns the next
 * page of {id, thumbnailUrl} rows after `cursor`; `update` writes a durable URL
 * back. Keyset pagination (`id asc`) so concurrent inserts can't shift rows.
 */
async function backfillModel(
  label: string,
  keyPrefix: string,
  limit: number | null,
  loadPage: (
    cursor: string | undefined,
    take: number,
  ) => Promise<Array<{ id: string; thumbnailUrl: string | null }>>,
  // Only ever invoked with a CONFIRMED-durable url (see the call site), so
  // every implementation stamps `thumbnailMirroredAt` unconditionally.
  update: (id: string, thumbnailUrl: string) => Promise<void>,
): Promise<BackfillStats> {
  const stats: BackfillStats = {
    scanned: 0,
    mirrored: 0,
    skippedAlreadyDurable: 0,
    needsReScrape: 0,
  };
  let cursor: string | undefined;

  for (;;) {
    if (limit !== null && stats.scanned >= limit) break;
    const remaining = limit === null ? BATCH_SIZE : Math.min(BATCH_SIZE, limit - stats.scanned);
    if (remaining <= 0) break;

    const rows = await loadPage(cursor, remaining);
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;
    stats.scanned += rows.length;

    // Defence-in-depth: the query already excludes durable URLs, but re-check
    // here so a slightly-stale filter never causes a needless re-download.
    const work = rows.filter((r) => {
      if (isDurableThumbnailUrl(r.thumbnailUrl)) {
        stats.skippedAlreadyDurable++;
        return false;
      }
      return r.thumbnailUrl != null;
    });

    const mirrored = await mirrorThumbnails(
      work.map((r) => ({ key: `${keyPrefix}-${r.id}`, url: r.thumbnailUrl })),
      CONCURRENCY,
    );

    for (let i = 0; i < work.length; i++) {
      const row = work[i];
      const next = mirrored[i];
      // Only write when the mirror actually produced a durable url. A
      // non-durable result means the source expired → leave it for re-scrape.
      // `durable` is now reported explicitly instead of being inferred from
      // "the url came back changed".
      if (next.durable && next.url) {
        await update(row.id, next.url);
        stats.mirrored++;
      } else {
        stats.needsReScrape++;
      }
    }

    console.log(
      `[backfill-thumbnail-mirror] ${label}: scanned ${stats.scanned} | mirrored ${stats.mirrored} | already-durable ${stats.skippedAlreadyDurable} | needs-rescrape ${stats.needsReScrape}`,
    );
  }

  return stats;
}

async function main(): Promise<void> {
  const limit = parseLimit();
  console.log(
    `[backfill-thumbnail-mirror] Starting${limit !== null ? ` (limit ${limit} rows per model)` : ""}…`,
  );

  // PublicCreatorVideo — only non-null thumbnails that aren't already on our
  // CDN/S3. The host filters mirror isDurableThumbnailUrl so the DB does most
  // of the pruning; the in-memory re-check covers edge hosts.
  const creatorStats = await backfillModel(
    "PublicCreatorVideo",
    "creator-backfill",
    limit,
    (cursor, take) =>
      prisma.publicCreatorVideo.findMany({
        where: {
          thumbnailUrl: { not: null },
          NOT: [
            { thumbnailUrl: { contains: "media.rippleugc.com" } },
            { thumbnailUrl: { contains: ".amazonaws.com" } },
          ],
        },
        orderBy: { id: "asc" },
        take,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        select: { id: true, thumbnailUrl: true },
      }),
    async (id, thumbnailUrl) => {
      await prisma.publicCreatorVideo.update({
        where: { id },
        data: { thumbnailUrl, thumbnailMirroredAt: new Date() },
      });
    },
  );

  // TrendingFormatExampleVideo — admin-curated + auto-published example rows.
  const exampleStats = await backfillModel(
    "TrendingFormatExampleVideo",
    "example-backfill",
    limit,
    (cursor, take) =>
      prisma.trendingFormatExampleVideo.findMany({
        where: {
          thumbnailUrl: { not: null },
          NOT: [
            { thumbnailUrl: { contains: "media.rippleugc.com" } },
            { thumbnailUrl: { contains: ".amazonaws.com" } },
          ],
        },
        orderBy: { id: "asc" },
        take,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        select: { id: true, thumbnailUrl: true },
      }),
    async (id, thumbnailUrl) => {
      await prisma.trendingFormatExampleVideo.update({
        where: { id },
        data: { thumbnailUrl, thumbnailMirroredAt: new Date() },
      });
    },
  );

  // TrendVideo — niche-discovery corpus (lib/inspiration/ingest.ts now mirrors
  // at fetch time, but pre-fix rows still hold ephemeral signed URLs). May be
  // empty today; the block exists for completeness + future-proofing.
  const trendStats = await backfillModel(
    "TrendVideo",
    "trend-backfill",
    limit,
    (cursor, take) =>
      prisma.trendVideo.findMany({
        where: {
          thumbnailUrl: { not: null },
          NOT: [
            { thumbnailUrl: { contains: "media.rippleugc.com" } },
            { thumbnailUrl: { contains: ".amazonaws.com" } },
          ],
        },
        orderBy: { id: "asc" },
        take,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        select: { id: true, thumbnailUrl: true },
      }),
    async (id, thumbnailUrl) => {
      await prisma.trendVideo.update({
        where: { id },
        data: { thumbnailUrl, thumbnailMirroredAt: new Date() },
      });
    },
  );

  console.log("[backfill-thumbnail-mirror] ──────── SUMMARY ────────");
  for (const [label, s] of [
    ["PublicCreatorVideo", creatorStats],
    ["TrendingFormatExampleVideo", exampleStats],
    ["TrendVideo", trendStats],
  ] as const) {
    console.log(
      `[backfill-thumbnail-mirror] ${label}: scanned=${s.scanned} mirrored=${s.mirrored} skipped-already-durable=${s.skippedAlreadyDurable} failed-expired(needs-rescrape)=${s.needsReScrape}`,
    );
  }
  const totalMirrored =
    creatorStats.mirrored + exampleStats.mirrored + trendStats.mirrored;
  const totalExpired =
    creatorStats.needsReScrape +
    exampleStats.needsReScrape +
    trendStats.needsReScrape;
  console.log(
    `[backfill-thumbnail-mirror] Done — mirrored ${totalMirrored} thumbnail(s); ${totalExpired} already-expired left for re-scrape.`,
  );
}

main()
  .catch((err) => {
    console.error("[backfill-thumbnail-mirror] FATAL:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
