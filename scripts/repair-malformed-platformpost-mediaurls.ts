/**
 * Repair `PlatformPost.mediaUrl` values that are not absolute URLs at all.
 *
 * ## The defect
 *
 * A host census of all 17,279 non-null `PlatformPost.mediaUrl` rows (2026-07-26,
 * read-only) found 18 legitimate CDN hosts plus 5 rows that do not parse as a
 * URL. Their stored value is a bare storage KEY PATH carrying a malformed
 * prefix — e.g. `…/inspiration/example-videos/platformpost-pfm-<id>.jpg` — with
 * no scheme and no host. All 5 were written by the thumbnail mirror on
 * 2026-07-25 and all 5 point at objects that DO exist: every one HEAD-checks 200
 * on the CDN. So the bytes are fine and only the persisted string is wrong,
 * which means these posts render a broken image for no reason at all.
 *
 * ## Why this needs its own script
 *
 * `scripts/rewrite-bare-s3-urls-to-cdn.ts` cannot see these rows. Its selector
 * matches the bare-BUCKET host (`<bucket>.s3.<region>.amazonaws.com`), and a
 * value with no host matches nothing. Without this script these 5 rows survive
 * the S3→CDN cutover, survive the bucket going private, and stay broken
 * permanently. They are a genuinely separate defect, not a subset of that one.
 *
 * ## What it does
 *
 * For each row whose `mediaUrl` does not start with `http://` or `https://`:
 *   1. Extract the storage key — everything from the first known key-prefix
 *      segment onward. The prefix allowlist is CLOSED and hardcoded; a value
 *      that does not contain one is left ALONE and reported, never guessed at.
 *   2. Build `${MEDIA_CDN_URL}/${key}`.
 *   3. HEAD-check that URL. Only a 200 is accepted.
 *   4. Rewrite, guarded on the old value, so a row a live writer changed
 *      underneath us is skipped rather than clobbered.
 *
 * A row whose CDN URL does not return 200 is NOT rewritten and NOT nulled — it
 * is reported for a human. Nulling would silently discard the only pointer we
 * have to the object.
 *
 * ## DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY
 *
 *   Dry run (zero writes):
 *     MEDIA_CDN_URL="https://media.rippleugc.com" \
 *       DOTENV_CONFIG_PATH=.env.local npx tsx scripts/repair-malformed-platformpost-mediaurls.ts
 *
 *   Apply:
 *     …same… --apply
 *
 * IDEMPOTENT: once rewritten a row starts with `https://` and is invisible to
 * the selector, so a re-run is a no-op.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { getMediaCdnOrigin, isS3StorageHost } from "@/lib/storage-url";

/**
 * Known storage key prefixes. CLOSED allowlist — the key is only ever taken
 * from the first match of one of these, never inferred from the malformed
 * prefix, which is exactly the part we do not trust.
 */
const KEY_PREFIXES = [
  "inspiration/",
  "thumbs/",
  "sapient/",
  "mirrored/",
] as const;

const APPLY = process.argv.includes("--apply");

/**
 * Resolve the CDN origin through the ONE validated resolver.
 *
 * Deliberately NOT `getPublicUrl()` and deliberately NOT a direct env read:
 *
 *   - `getPublicUrl()` falls back to the bare-bucket host when the CDN origin
 *     is unusable. That fallback is correct for a request path (it degrades to
 *     a URL that still resolves today) but WRONG here: this script's whole job
 *     is to write CDN URLs, and silently writing bare-bucket URLs would create
 *     exactly the rows `scripts/rewrite-bare-s3-urls-to-cdn.ts` exists to
 *     remove. A migration script must throw, not degrade.
 *   - Reading `process.env` directly and concatenating is the line that
 *     corrupted 1,018 production rows, and `lib/__tests__/
 *     media-cdn-url-hardening.test.ts` rightly fails the build for it.
 *
 * `getMediaCdnOrigin()` gates the read through `isValidMediaCdnOrigin()` and
 * returns null on unset-or-invalid, so throwing on null gives a validated
 * origin with no second implementation of the validation.
 */
function resolveCdnBase(): string {
  const cdn = getMediaCdnOrigin();
  if (!cdn) {
    throw new Error(
      "No valid CDN origin. MEDIA_CDN_URL is unset or failed validation " +
        "(see getMediaCdnOrigin). This script rewrites rows TO that host, and " +
        "must not fall back to the bare bucket — refusing rather than writing " +
        "URLs the S3->CDN migration would just have to undo.",
    );
  }
  const host = new URL(cdn).host;
  if (isS3StorageHost(host)) {
    throw new Error(
      `CDN origin resolves to the bare S3 host ("${host}") — that is the host ` +
        `we are migrating AWAY from.`,
    );
  }
  return cdn;
}

/** Everything from the first known key prefix onward, or null if none matches. */
function extractKey(value: string): string | null {
  for (const p of KEY_PREFIXES) {
    const i = value.indexOf(p);
    if (i !== -1) return value.slice(i);
  }
  return null;
}

async function headOk(url: string): Promise<number> {
  try {
    const res = await fetch(url, { method: "HEAD" });
    return res.status;
  } catch {
    return 0;
  }
}

async function main() {
  const cdn = resolveCdnBase();
  console.log(
    `[repair-malformed-platformpost-mediaurls] ${
      APPLY ? "APPLY — will write" : "DRY RUN — read-only, no writes"
    } · cdn=${cdn}\n`,
  );

  const rows = await prisma.$queryRawUnsafe<{ id: string; mediaurl: string }[]>(
    `SELECT id, "mediaUrl" AS mediaurl
       FROM "PlatformPost"
      WHERE "mediaUrl" IS NOT NULL AND "mediaUrl" !~ '^https?://'
      ORDER BY id`,
  );

  console.log(`  candidates (mediaUrl is not an absolute URL): ${rows.length}\n`);

  let rewritten = 0;
  let skippedNoKey = 0;
  let skippedNotOnCdn = 0;
  let skippedRaced = 0;

  for (const row of rows) {
    const key = extractKey(row.mediaurl);
    if (!key) {
      skippedNoKey++;
      console.log(`  SKIP ${row.id} — no known key prefix; left untouched for review`);
      continue;
    }

    const target = `${cdn}/${key}`;
    const status = await headOk(target);
    if (status !== 200) {
      skippedNotOnCdn++;
      console.log(`  SKIP ${row.id} — CDN returned ${status} for /${key}; NOT rewritten, NOT nulled`);
      continue;
    }

    if (!APPLY) {
      rewritten++;
      console.log(`  WOULD REWRITE ${row.id} -> /${key}  (CDN 200)`);
      continue;
    }

    // Guarded on the old value: a live writer that changed it wins, not us.
    const n = await prisma.$executeRawUnsafe(
      `UPDATE "PlatformPost" SET "mediaUrl" = $1 WHERE id = $2 AND "mediaUrl" = $3`,
      target,
      row.id,
      row.mediaurl,
    );
    if (n === 1) {
      rewritten++;
      console.log(`  REWROTE ${row.id} -> /${key}`);
    } else {
      skippedRaced++;
      console.log(`  SKIP ${row.id} — value changed underneath us; not clobbered`);
    }
  }

  console.log(`\n  ── summary ──`);
  console.log(`  ${APPLY ? "rewritten" : "would rewrite"} ....... ${rewritten}`);
  console.log(`  skipped (no key prefix) . ${skippedNoKey}`);
  console.log(`  skipped (not 200 on CDN)  ${skippedNotOnCdn}`);
  if (APPLY) console.log(`  skipped (raced) ......... ${skippedRaced}`);
  console.log(
    `\n[repair-malformed-platformpost-mediaurls] ${
      APPLY ? `APPLY complete — ${rewritten} row(s) written.` : `DRY RUN complete — 0 rows written.`
    }\n`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
