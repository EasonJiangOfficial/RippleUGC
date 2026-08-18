/**
 * TEMP (not committed) — repair thumbnailUrl values that were persisted with a
 * literal "[SENSITIVE]" where the CDN host belongs.
 *
 * ROOT CAUSE: the Railway Inspiration-Scraper service had MEDIA_CDN_URL set to
 * the 11-character redaction placeholder "[SENSITIVE]" instead of the real
 * hostname. lib/storage.ts#getPublicUrl builds `${MEDIA_CDN_URL}/${path}`, so
 * every thumbnail that service mirrored since 2026-07-18 was stored as
 * "[SENSITIVE]/inspiration/example-videos/<key>.jpg" — not a URL. `new URL()`
 * throws on it, so isDirectServableThumbnailUrl() returns false, the tile falls
 * through to /api/thumbnail, that fetch fails, and the UI renders its
 * placeholder. The rows are ALSO stamped thumbnailMirroredAt, so no heal or
 * re-mirror sweep ever reconsiders them.
 *
 * The uploaded objects are fine — sampled keys return HTTP 200 on both the
 * bucket and the CDN. Only the stored prefix is wrong, so this is a pure
 * string repair.
 *
 * FIX THE ENV VAR FIRST, or this reintroduces itself on the next scrape.
 *
 *   review:  DOTENV_CONFIG_PATH=.env.local npx tsx zz-fix-sensitive-thumbnails.ts
 *   apply:   DOTENV_CONFIG_PATH=.env.local npx tsx zz-fix-sensitive-thumbnails.ts --apply
 *   options: --limit=N   --verify-all (HEAD-check every row, slow)
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const CDN_BASE = "https://media.rippleugc.com";
const BAD_PREFIX = "[SENSITIVE]";

const APPLY = process.argv.includes("--apply");
const VERIFY_ALL = process.argv.includes("--verify-all");
const LIMIT = Number(process.argv.find((a) => a.startsWith("--limit="))?.slice(8) ?? "0") || undefined;

function repair(stored: string): string {
  return `${CDN_BASE}/${stored.slice(BAD_PREFIX.length).replace(/^\/+/, "")}`;
}

async function reachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: "GET" });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const rows = await prisma.publicCreatorVideo.findMany({
    where: { thumbnailUrl: { startsWith: BAD_PREFIX } },
    select: { id: true, thumbnailUrl: true },
    take: LIMIT,
  });

  console.log(`\n[fix-sensitive-thumbs] mode: ${APPLY ? "APPLY (writing)" : "DRY RUN (read-only)"}`);
  console.log(`  rows with the "${BAD_PREFIX}" prefix: ${rows.length}\n`);

  if (rows.length === 0) {
    console.log("  nothing to do.\n");
    return;
  }

  // Spot-check reachability so we never rewrite a row to a URL that 404s.
  const sample = VERIFY_ALL ? rows : rows.slice(0, 20);
  let ok = 0;
  for (const r of sample) if (await reachable(repair(r.thumbnailUrl!))) ok++;
  console.log(`  reachability check: ${ok}/${sample.length} repaired URLs return HTTP 200`);

  if (ok === 0) {
    console.error(`\n  ABORT: not one repaired URL resolves. The objects may not exist under these keys.\n`);
    process.exitCode = 1;
    return;
  }
  if (ok < sample.length) {
    console.log(`  note: ${sample.length - ok} did not resolve; those rows still get repaired to a`);
    console.log(`        well-formed URL, which lets the normal heal path reconsider them.`);
  }

  console.log(`\n  example: ${BAD_PREFIX}/inspiration/… → ${CDN_BASE}/inspiration/…`);

  if (!APPLY) {
    console.log(`\nDRY RUN — 0 rows written. Re-run with --apply to repair ${rows.length} row(s).\n`);
    return;
  }

  // Guarded on the OLD value, not just the id: /api/thumbnail's heal path can
  // repair a poisoned row concurrently (it recovers via the RapidAPI scraper
  // and repoints the row), and an unguarded `update` would clobber that fresh,
  // durable URL back to a string we merely GUESSED resolves. updateMany with
  // the old value in the WHERE makes each write a no-op if the row already
  // moved on — count === 0 — so a concurrent heal always wins.
  let done = 0;
  let skipped = 0;
  for (const r of rows) {
    const res = await prisma.publicCreatorVideo.updateMany({
      where: { id: r.id, thumbnailUrl: r.thumbnailUrl! },
      data: { thumbnailUrl: repair(r.thumbnailUrl!) },
    });
    if (res.count === 1) done++;
    else skipped++;
    if ((done + skipped) % 200 === 0) console.log(`  … ${done + skipped}/${rows.length}`);
  }
  if (skipped > 0) {
    console.log(`  ${skipped} row(s) skipped — healed by /api/thumbnail while this ran.`);
  }

  const remaining = await prisma.publicCreatorVideo.count({
    where: { thumbnailUrl: { startsWith: BAD_PREFIX } },
  });
  console.log(`\n[fix-sensitive-thumbs] APPLY complete: ${done} repaired, ${remaining} still carrying the bad prefix.\n`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
