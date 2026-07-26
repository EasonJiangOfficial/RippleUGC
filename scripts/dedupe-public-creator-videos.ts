/**
 * Merge the duplicate `PublicCreatorVideo` rows created by the Instagram
 * media-id float64 precision bug (see lib/scrape/lossless-json.ts).
 *
 * WHAT BROKE: IG media ids (`pk`) are 19-digit 64-bit integers. axios's
 * default response transform is `JSON.parse`, which rounds them to float64
 * before any code runs — so the looter2 scrape path stored
 * `3912497889073778000` for the post whose true id is `3912497889073777967`.
 * The PFM-preferred path (lib/scrape/pfm-preferred.ts) derives the same id by
 * BigInt-decoding the permalink shortcode, so it always stored the EXACT
 * value. Two different strings for one post ⇒ the
 * `@@unique([creatorId, platformVideoId])` key never fired ⇒ two rows.
 *
 * Production probe, 2026-07-24 (read-only): 5,556 duplicate groups /
 * 5,800 surplus rows = 33.2% of the table; 94.8% of groups are exactly one
 * exact-id row plus one rounded-id row.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only — no UPDATE, no DELETE,
 * no external calls. It prints the full merge plan and the salvage counts.
 *
 *   Dry run (default, zero writes):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/dedupe-public-creator-videos.ts
 *
 *   Apply:
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/dedupe-public-creator-videos.ts --apply
 *
 *   Options:
 *     --limit=N        Cap groups processed. Recommended for a first --apply
 *                      run (e.g. --limit=25) to eyeball the result.
 *     --creator=<id>   Restrict to one PublicCreator.
 *     --verbose        Print every group's plan, not just the first 20.
 *
 * ── WHICH ROW SURVIVES ────────────────────────────────────────────────────
 * The grouping key is (creatorId, permalink shortcode) — the post's true
 * identity, independent of which id space a row happens to sit in. For each
 * group we compute the CANONICAL id by BigInt-decoding that shortcode (this
 * is the id every scrape writes now that the parse is fixed).
 *
 *   1. The row already holding the canonical id survives. At most one row can
 *      hold it (the unique constraint guarantees that), and keeping it means
 *      the next scrape upserts straight onto the survivor instead of
 *      re-creating the duplicate we just merged.
 *   2. If no row holds it, the OLDEST row by createdAt survives, and its
 *      `platformVideoId` is rewritten to the canonical id — same
 *      future-proofing, applied to the row with the longest history.
 *
 * Deletes happen BEFORE the id rewrite inside each transaction, so the rewrite
 * can never collide with a loser still holding that id.
 *
 * ── WHAT THE LOSERS CARRY, AND HOW IT IS PRESERVED ────────────────────────
 * Merging is destructive and irreversible, so every column a loser can hold
 * that the survivor might lack is salvaged onto the survivor first:
 *
 *   transcript                  ASR output — expensive to regenerate. Taken
 *                               when the survivor has none.
 *   hook / format / enrichedAt  LLM enrichment. Moved as a SET with the
 *                               embedding, never piecemeal.
 *   embedding                   pgvector(1536). Prisma cannot read or write
 *                               `Unsupported` columns, so it is copied with
 *                               raw SQL — a Prisma-only merge would silently
 *                               drop it.
 *   mediaUrl                    Direct CDN url used by transcription.
 *   thumbnailUrl +              Copied as a PAIR. Moving the URL without its
 *     thumbnailMirroredAt       stamp would relabel a durable mirror as
 *                               un-mirrored and trigger a needless re-mirror;
 *                               moving the stamp without the URL would claim
 *                               durability for a URL that never had it.
 *   mirroredVideoKey +          Copied as a PAIR — the S3 object key and the
 *     mirroredVideoAt           time it landed. Dropping the key ORPHANS the
 *                               S3 object: bytes we paid to store, with
 *                               nothing left pointing at them.
 *   viewCount/likeCount/        MAX across the group. The rounded-id row is
 *     commentCount              often the one being actively refreshed, so it
 *                               frequently holds the higher counts.
 *   createdAt                   MIN across the group — preserves true
 *                               discovery date for age-out and ordering.
 *   lastMetricSyncAt            MAX — the most recent refresh wins.
 *   videoMirrorAttemptedAt      MAX — keeps the failure cooldown honest.
 *   retiredAt                   NULL if ANY row is active. Retiring a row that
 *                               another copy says is live would drop it out of
 *                               the metric-refresh set.
 *   asrDeferredUntil            NULL if any row is un-deferred.
 *   unEnrichable + reason +     Cleared as a SET when any row is enrichable.
 *     unEnrichableCheckedAt     A false unEnrichable permanently hides the row.
 *   caption                     Taken when the survivor's is null.
 *   thumbnailDeadAt + reason +  NULL (with its 3 companion fields) if ANY row
 *     confirmedCount +          in the group is currently alive
 *     lastAttemptAt             (thumbnailDeadAt === null) — same "liveness
 *                               wins" treatment as retiredAt/asrDeferredUntil/
 *                               unEnrichable above. Ported from
 *                               scripts/dedupe-trend-videos.ts (#1066), which
 *                               added this rule for TrendVideo's copy of the
 *                               identical column quartet and flagged its
 *                               absence here as a gap. This script's one and
 *                               only production --apply run (2026-07-2x:
 *                               5,672 groups merged, 5,916 rows deleted, 0
 *                               failures) predates this rule, so nothing was
 *                               retroactively fixed by adding it — it only
 *                               changes the plan for groups merged from here
 *                               on (a future re-run, or the remaining
 *                               never-duplicated rows). Worst case without
 *                               this rule: a survivor keeps a stale dead-mark
 *                               a sibling row had already disproven, which the
 *                               normal heal path (lib/inspiration/thumbnail-
 *                               dead-state.ts) clears on its own soon after —
 *                               never data loss or corruption.
 *
 * ── INBOUND REFERENCES ────────────────────────────────────────────────────
 * Two tables point at PublicCreatorVideo.id by convention, with NO foreign key
 * (loose by design), so the database will not stop us from orphaning them:
 *
 *   ScheduledPost.referenceVideoId  (where referenceVideoType =
 *                                    PUBLIC_CREATOR_VIDEO)
 *   SapientScan.sourceId            (where source = 'PUBLIC_CREATOR_VIDEO')
 *
 * Both are repointed from loser → survivor INSIDE the same transaction as the
 * delete. An orphaned reference is worse than a duplicate: the planner card
 * loses its live source row and falls back to a frozen snapshot.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { igShortcodeToPk, extractIgShortcodeFromUrl } from "@/lib/scrape/pfm-preferred";
import type { Prisma } from "@prisma/client";

function argValue(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

/** The columns the merge reads. Note `embedding` is absent — see below. */
const ROW_SELECT = {
  id: true,
  creatorId: true,
  platformVideoId: true,
  postUrl: true,
  caption: true,
  thumbnailUrl: true,
  thumbnailMirroredAt: true,
  thumbnailDeadAt: true,
  thumbnailDeadReason: true,
  thumbnailDeadConfirmedCount: true,
  thumbnailDeadLastAttemptAt: true,
  mediaUrl: true,
  mirroredVideoKey: true,
  mirroredVideoAt: true,
  videoMirrorAttemptedAt: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  postedAt: true,
  transcript: true,
  hook: true,
  format: true,
  enrichedAt: true,
  asrDeferredUntil: true,
  unEnrichable: true,
  unEnrichableReason: true,
  unEnrichableCheckedAt: true,
  lastMetricSyncAt: true,
  retiredAt: true,
  createdAt: true,
} as const;

export type Row = Prisma.PublicCreatorVideoGetPayload<{ select: typeof ROW_SELECT }>;

/** Non-null max helper (dates). */
function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

export interface GroupPlan {
  creatorId: string;
  shortcode: string;
  canonicalId: string;
  survivor: Row;
  losers: Row[];
  /** Survivor's platformVideoId needs rewriting to the canonical id. */
  rewriteId: boolean;
  /** Field-level salvage the survivor gains from the losers. */
  salvage: Prisma.PublicCreatorVideoUpdateInput;
  salvagedFields: string[];
  /** Loser ids whose embedding should be copied (survivor has none). */
  embeddingDonorId: string | null;
}

/**
 * Pure planning function for one duplicate-shortcode group — no I/O, no
 * Prisma calls. Extracted (mirroring scripts/dedupe-trend-videos.ts's own
 * `buildGroupPlan`) so the survivor-selection and salvage rules, including
 * the thumbnailDeadAt liveness-wins rule below, can be exercised directly
 * against synthetic fixtures (see
 * scripts/__tests__/dedupe-public-creator-videos-plan.test.ts) without
 * touching the database.
 */
export function buildGroupPlan(
  creatorId: string,
  shortcode: string,
  g: Row[],
  withEmbedding: Set<string>,
): GroupPlan {
  const canonicalId = igShortcodeToPk(shortcode)!;

  const byCreatedAt = [...g].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const canonicalHolder = byCreatedAt.find(
    (r) => r.platformVideoId === canonicalId,
  );
  const survivor = canonicalHolder ?? byCreatedAt[0];
  const losers = g.filter((r) => r.id !== survivor.id);

  const salvage: Prisma.PublicCreatorVideoUpdateInput = {};
  const salvagedFields: string[] = [];
  const note = (f: string) => salvagedFields.push(f);

  // Scalars where "any non-null loser value wins if survivor is null".
  if (!survivor.transcript) {
    const donor = losers.find((l) => l.transcript);
    if (donor) {
      salvage.transcript = donor.transcript;
      note("transcript");
    }
  }
  if (!survivor.mediaUrl) {
    const donor = losers.find((l) => l.mediaUrl);
    if (donor) {
      salvage.mediaUrl = donor.mediaUrl;
      note("mediaUrl");
    }
  }
  if (!survivor.caption) {
    const donor = losers.find((l) => l.caption);
    if (donor) {
      salvage.caption = donor.caption;
      note("caption");
    }
  }

  // Thumbnail: URL + durability stamp move together or not at all.
  if (!survivor.thumbnailMirroredAt) {
    const donor = losers.find((l) => l.thumbnailMirroredAt && l.thumbnailUrl);
    if (donor) {
      salvage.thumbnailUrl = donor.thumbnailUrl;
      salvage.thumbnailMirroredAt = donor.thumbnailMirroredAt;
      note("thumbnailUrl+thumbnailMirroredAt");
    } else if (!survivor.thumbnailUrl) {
      const any = losers.find((l) => l.thumbnailUrl);
      if (any) {
        salvage.thumbnailUrl = any.thumbnailUrl;
        note("thumbnailUrl");
      }
    }
  }

  // S3 video mirror: key + timestamp move together. Dropping the key
  // orphans the object in the bucket.
  if (!survivor.mirroredVideoKey) {
    const donor = losers.find((l) => l.mirroredVideoKey);
    if (donor) {
      salvage.mirroredVideoKey = donor.mirroredVideoKey;
      salvage.mirroredVideoAt = donor.mirroredVideoAt;
      note("mirroredVideoKey+mirroredVideoAt");
    }
  }

  // Enrichment moves as a set (hook/format/enrichedAt + embedding below).
  let embeddingDonorId: string | null = null;
  if (!survivor.enrichedAt) {
    const donor = losers.find((l) => l.enrichedAt);
    if (donor) {
      salvage.hook = donor.hook;
      salvage.format = donor.format;
      salvage.enrichedAt = donor.enrichedAt;
      note("hook+format+enrichedAt");
    }
  }
  if (!withEmbedding.has(survivor.id)) {
    const donor =
      losers.find((l) => withEmbedding.has(l.id) && l.enrichedAt) ??
      losers.find((l) => withEmbedding.has(l.id));
    if (donor) {
      embeddingDonorId = donor.id;
      note("embedding");
    }
  }

  // Counters: MAX across the group.
  const maxView = Math.max(...g.map((r) => r.viewCount));
  const maxLike = Math.max(...g.map((r) => r.likeCount));
  const maxComment = Math.max(...g.map((r) => r.commentCount));
  if (maxView > survivor.viewCount) {
    salvage.viewCount = maxView;
    note("viewCount");
  }
  if (maxLike > survivor.likeCount) {
    salvage.likeCount = maxLike;
    note("likeCount");
  }
  if (maxComment > survivor.commentCount) {
    salvage.commentCount = maxComment;
    note("commentCount");
  }

  // Earliest discovery wins.
  const minCreated = g.reduce(
    (m, r) => (r.createdAt < m ? r.createdAt : m),
    survivor.createdAt,
  );
  if (minCreated < survivor.createdAt) {
    salvage.createdAt = minCreated;
    note("createdAt");
  }

  // Most recent refresh / mirror attempt wins.
  const maxSync = g.reduce<Date | null>(
    (m, r) => maxDate(m, r.lastMetricSyncAt),
    null,
  );
  if (maxSync && (!survivor.lastMetricSyncAt || maxSync > survivor.lastMetricSyncAt)) {
    salvage.lastMetricSyncAt = maxSync;
    note("lastMetricSyncAt");
  }
  const maxAttempt = g.reduce<Date | null>(
    (m, r) => maxDate(m, r.videoMirrorAttemptedAt),
    null,
  );
  if (
    maxAttempt &&
    (!survivor.videoMirrorAttemptedAt || maxAttempt > survivor.videoMirrorAttemptedAt)
  ) {
    salvage.videoMirrorAttemptedAt = maxAttempt;
    note("videoMirrorAttemptedAt");
  }

  // Liveness: if ANY copy is active/enrichable/alive, the merged row is too.
  if (survivor.retiredAt && g.some((r) => r.retiredAt === null)) {
    salvage.retiredAt = null;
    note("retiredAt→null");
  }
  if (survivor.asrDeferredUntil && g.some((r) => r.asrDeferredUntil === null)) {
    salvage.asrDeferredUntil = null;
    note("asrDeferredUntil→null");
  }
  if (survivor.unEnrichable && g.some((r) => !r.unEnrichable)) {
    salvage.unEnrichable = false;
    salvage.unEnrichableReason = null;
    salvage.unEnrichableCheckedAt = null;
    note("unEnrichable→false");
  }
  // Ported from scripts/dedupe-trend-videos.ts (#1066) — this quartet exists
  // on PublicCreatorVideo too but was missed the first time this script was
  // written; see this file's module docstring for the "salvage this on a
  // future re-run" rationale (the already-applied production run predates
  // this rule, so it never had anything to clear).
  if (survivor.thumbnailDeadAt && g.some((r) => r.thumbnailDeadAt === null)) {
    salvage.thumbnailDeadAt = null;
    salvage.thumbnailDeadReason = null;
    salvage.thumbnailDeadConfirmedCount = 0;
    salvage.thumbnailDeadLastAttemptAt = null;
    note("thumbnailDeadAt→null");
  }

  return {
    creatorId,
    shortcode,
    canonicalId,
    survivor,
    losers,
    rewriteId: survivor.platformVideoId !== canonicalId,
    salvage,
    salvagedFields,
    embeddingDonorId,
  };
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const verbose = process.argv.includes("--verbose");
  const limitRaw = argValue("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  if (limitRaw && (!Number.isFinite(limit!) || limit! <= 0)) {
    throw new Error(`--limit must be a positive integer, got "${limitRaw}"`);
  }
  const creatorFilter = argValue("creator");

  console.log(
    `[dedupe-pcv] mode: ${apply ? "APPLY (writing)" : "DRY RUN — read-only, no writes"}`,
  );

  const rows = await prisma.publicCreatorVideo.findMany({
    where: {
      creator: { platform: "INSTAGRAM" },
      ...(creatorFilter ? { creatorId: creatorFilter } : {}),
    },
    select: ROW_SELECT,
    orderBy: { createdAt: "asc" },
  });
  console.log(`[dedupe-pcv] scanned ${rows.length} Instagram rows`);

  // ── Group by (creatorId, shortcode) ──────────────────────────────────────
  const groups = new Map<string, Row[]>();
  let noShortcode = 0;
  for (const r of rows) {
    const sc = extractIgShortcodeFromUrl(r.postUrl);
    if (!sc || !igShortcodeToPk(sc)) {
      noShortcode++;
      continue;
    }
    // NUL is the composite-key separator, written as an ESCAPE and never as a
    // literal control byte in this file. It is deliberately a character that
    // cannot occur in a cuid or an Instagram shortcode, so a (creatorId,
    // shortcode) pair can never be ambiguous -- do NOT "simplify" it to ":" or
    // "-", both of which appear in real ids and would collide. The escape is
    // byte-identical at runtime while keeping the source pure ASCII, so git
    // stops treating this file as binary and diffs stay reviewable.
    const key = `${r.creatorId}\u0000${sc}`;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  }
  if (noShortcode > 0) {
    console.log(
      `[dedupe-pcv] ${noShortcode} row(s) had no decodable shortcode in postUrl — SKIPPED (never merged, never deleted)`,
    );
  }

  const dupKeys = [...groups.entries()].filter(([, g]) => g.length > 1);
  console.log(`[dedupe-pcv] duplicate groups: ${dupKeys.length}`);

  // ── Which rows already carry an embedding? (pgvector — raw SQL only) ─────
  const dupRowIds = dupKeys.flatMap(([, g]) => g.map((r) => r.id));
  const withEmbedding = new Set<string>();
  if (dupRowIds.length > 0) {
    const hits = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM "PublicCreatorVideo"
      WHERE id = ANY(${dupRowIds}::text[]) AND embedding IS NOT NULL
    `;
    for (const h of hits) withEmbedding.add(h.id);
  }
  console.log(
    `[dedupe-pcv] rows in duplicate groups: ${dupRowIds.length} (${withEmbedding.size} carry a pgvector embedding)`,
  );

  // ── Build the plan ───────────────────────────────────────────────────────
  const plans: GroupPlan[] = dupKeys.map(([key, g]) => {
    const [creatorId, shortcode] = key.split("\u0000");
    return buildGroupPlan(creatorId, shortcode, g, withEmbedding);
  });

  const selected = limit ? plans.slice(0, limit) : plans;

  // ── Inbound references ───────────────────────────────────────────────────
  const loserIds = selected.flatMap((p) => p.losers.map((l) => l.id));
  const schedRefs = loserIds.length
    ? await prisma.scheduledPost.findMany({
        where: {
          referenceVideoType: "PUBLIC_CREATOR_VIDEO",
          referenceVideoId: { in: loserIds },
        },
        select: { id: true, referenceVideoId: true },
      })
    : [];
  const sapientRefs = loserIds.length
    ? await prisma.sapientScan.findMany({
        where: { source: "PUBLIC_CREATOR_VIDEO", sourceId: { in: loserIds } },
        select: { id: true, sourceId: true },
      })
    : [];

  // ── Report ───────────────────────────────────────────────────────────────
  const surplus = selected.reduce((n, p) => n + p.losers.length, 0);
  const salvageTally = new Map<string, number>();
  for (const p of selected)
    for (const f of p.salvagedFields)
      salvageTally.set(f, (salvageTally.get(f) ?? 0) + 1);

  console.log("");
  console.log("──────── MERGE PLAN ────────");
  console.log(`groups to merge        : ${selected.length}`);
  console.log(`rows to DELETE         : ${surplus}`);
  console.log(`survivors needing an id rewrite : ${selected.filter((p) => p.rewriteId).length}`);
  console.log(`ScheduledPost refs to repoint   : ${schedRefs.length}`);
  console.log(`SapientScan refs to repoint     : ${sapientRefs.length}`);
  console.log("");
  console.log("field salvage (groups where the survivor gains a loser's value):");
  if (salvageTally.size === 0) console.log("  (none)");
  for (const [f, n] of [...salvageTally.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${f.padEnd(34)} ${n}`);
  }

  console.log("");
  console.log("sample groups:");
  for (const p of selected.slice(0, verbose ? selected.length : 20)) {
    console.log(
      `  ${p.shortcode} keep=${p.survivor.platformVideoId}${p.rewriteId ? ` →REWRITE→ ${p.canonicalId}` : " (canonical)"} ` +
        `drop=[${p.losers.map((l) => l.platformVideoId).join(", ")}]` +
        (p.salvagedFields.length ? ` salvage=[${p.salvagedFields.join(",")}]` : ""),
    );
  }

  if (!apply) {
    console.log("");
    console.log(
      `[dedupe-pcv] DRY RUN complete — 0 rows written, 0 rows deleted.\n` +
        `Re-run with --apply to merge these ${selected.length} group(s) and delete ${surplus} row(s).`,
    );
    return;
  }

  // ── Apply ────────────────────────────────────────────────────────────────
  let merged = 0;
  let deleted = 0;
  let repointed = 0;
  let embeddingsCopied = 0;
  const failures: string[] = [];

  for (const p of selected) {
    const loserIdsForGroup = p.losers.map((l) => l.id);
    try {
      await prisma.$transaction(async (tx) => {
        // 1. Repoint loose inbound references BEFORE the delete, so no window
        //    exists where a reference points at a deleted row.
        const s = await tx.scheduledPost.updateMany({
          where: {
            referenceVideoType: "PUBLIC_CREATOR_VIDEO",
            referenceVideoId: { in: loserIdsForGroup },
          },
          data: { referenceVideoId: p.survivor.id },
        });
        const sc = await tx.sapientScan.updateMany({
          where: {
            source: "PUBLIC_CREATOR_VIDEO",
            sourceId: { in: loserIdsForGroup },
          },
          data: { sourceId: p.survivor.id },
        });
        repointed += s.count + sc.count;

        // 2. Salvage the losers' Prisma-visible columns onto the survivor.
        if (Object.keys(p.salvage).length > 0) {
          await tx.publicCreatorVideo.update({
            where: { id: p.survivor.id },
            data: p.salvage,
          });
        }

        // 3. Salvage the pgvector embedding — Prisma cannot express this.
        if (p.embeddingDonorId) {
          await tx.$executeRaw`
            UPDATE "PublicCreatorVideo" AS s
            SET embedding = d.embedding
            FROM "PublicCreatorVideo" AS d
            WHERE s.id = ${p.survivor.id} AND d.id = ${p.embeddingDonorId}
          `;
          embeddingsCopied++;
        }

        // 4. Delete the losers FIRST, then rewrite the survivor's id — the
        //    other order would collide on (creatorId, platformVideoId) when a
        //    loser still holds the canonical id.
        const del = await tx.publicCreatorVideo.deleteMany({
          where: { id: { in: loserIdsForGroup } },
        });
        deleted += del.count;

        if (p.rewriteId) {
          await tx.publicCreatorVideo.update({
            where: { id: p.survivor.id },
            data: { platformVideoId: p.canonicalId },
          });
        }
      });
      merged++;
    } catch (err) {
      failures.push(
        `${p.shortcode}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  console.log("");
  console.log("──────── APPLY RESULT ────────");
  console.log(`groups merged        : ${merged}`);
  console.log(`rows deleted         : ${deleted}`);
  console.log(`references repointed : ${repointed}`);
  console.log(`embeddings copied    : ${embeddingsCopied}`);
  console.log(`groups FAILED        : ${failures.length}`);
  for (const f of failures.slice(0, 20)) console.log(`  ${f}`);
}

main()
  .catch((err) => {
    console.error(
      "[dedupe-pcv] fatal:",
      err instanceof Error ? err.message : err,
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
