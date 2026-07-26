/**
 * Merge the duplicate `TrendVideo` rows created by the same Instagram
 * media-id float64 precision bug that produced `PublicCreatorVideo`'s
 * duplicates (see scripts/dedupe-public-creator-videos.ts and commit
 * 75daf2e7 / #1049 for the root cause: axios's default `JSON.parse`
 * response transform rounds IG's 19-digit `pk` to a float64 before any of
 * our code runs, so a row written from the raw provider response can hold
 * `3912497889073778000` for a post whose true id is `3912497889073777967`).
 *
 * TrendVideo's Instagram rows are populated by
 * app/api/admin/inspiration/seed-trend-from-creators/route.ts, which copies
 * `PublicCreatorVideo` rows into the niche-wide corpus and upserts on
 * `@@unique([platform, platformVideoId])`. Before PublicCreatorVideo's own
 * duplicates were merged (0 failures, verified), the SAME real post existed
 * there as two rows — one exact, one float64-rounded — and BOTH got copied
 * into TrendVideo as two separate rows here too, for the identical reason
 * the unique constraint never fired: the ids differ as strings.
 *
 * Production probe, 2026-07-25 (read-only): 3,750 TrendVideo rows, 3,394
 * Instagram. 1,794 of the Instagram rows carry a platformVideoId that
 * round-trips through `String(Number(id)) === id` (float64-lossy). 1,335
 * duplicate shortcode groups covering 1,470 surplus rows. TikTok is NOT
 * affected — TikTok's provider quotes its ids as strings (0 float64-lossy
 * TikTok rows found), matching the 0.04% "control" figure in #1049 — so
 * this script, like the original, is Instagram-only by construction.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only — no UPDATE, no DELETE,
 * no external calls. It prints the full merge plan and the salvage counts.
 *
 *   Dry run (default, zero writes):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/dedupe-trend-videos.ts
 *
 *   Apply:
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/dedupe-trend-videos.ts --apply
 *
 *   Options:
 *     --limit=N       Cap groups processed. Recommended for a first --apply
 *                     run (e.g. --limit=25) to eyeball the result.
 *     --niche=<id>    Restrict to one Niche (TrendVideo has no creator
 *                     relation — nicheId is the closest scoping knob).
 *     --verbose       Print every group's plan, not just the first 20.
 *
 * ── THE GROUPING KEY (this is the one thing that does NOT mirror the
 *    original 1:1 — TrendVideo has no creator relation) ────────────────────
 * PublicCreatorVideo is creator-scoped, so it grouped by (creatorId,
 * shortcode). TrendVideo has NO `creatorId` column at all — only `nicheId`
 * (required, `@relation` to Niche) and a plain `creatorHandle` string
 * (public username, not a relation). Its own uniqueness constraint is
 * `@@unique([platform, platformVideoId])` — GLOBAL, not scoped to a niche or
 * a handle — which is the tell: the schema's own model of "this video's
 * identity" is platform + id, full stop, not "this video within this
 * niche". A real Instagram post has exactly one shortcode-derived pk
 * regardless of which niche or creator it happens to be filed under, so the
 * grouping key here is **(platform='INSTAGRAM', shortcode extracted from
 * postUrl)** — no nicheId or creatorHandle in the key.
 *
 * This was verified empirically before relying on it: of the 1,335
 * duplicate groups found in production, ZERO span more than one nicheId and
 * ZERO span more than one creatorHandle — every duplicate pair/triple is
 * already internally consistent on both fields, exactly what you'd expect
 * from "the same post, seeded via the same creator's popularNicheId, twice
 * under two id spellings". The script still defensively checks this on
 * every group at plan time and PRINTS A WARNING (never silently overwrites
 * nicheId/creatorHandle) if a future group ever disagrees — see
 * `nicheMismatch`/`handleMismatch` below.
 *
 * ── WHICH ROW SURVIVES ────────────────────────────────────────────────────
 * Identical rule to the original, for the identical reason: the canonical id
 * is the one every future upsert will target, so the row that already holds
 * it (or is rewritten to hold it) is the one that should keep receiving
 * refreshes.
 *
 *   1. The row already holding the canonical id (BigInt-decoded from the
 *      shortcode) survives. At most one row can hold it.
 *   2. If no row holds it, the OLDEST row by createdAt survives, and its
 *      platformVideoId is rewritten to the canonical id.
 *
 * Deletes happen BEFORE the id rewrite inside each transaction, same
 * ordering reason as the original: the rewrite must never collide with a
 * loser still holding that id.
 *
 * ── FIELD SALVAGE (TrendVideo's OWN columns, decided fresh — NOT a copy of
 *    the original's list, though most rules land the same place) ─────────
 *   transcript                  ASR output. Taken when the survivor has none.
 *   caption                     Taken when the survivor's is null.
 *   mediaUrl                    Direct CDN url used by transcription/playback.
 *   thumbnailUrl +               Copied as a PAIR — same reasoning as the
 *     thumbnailMirroredAt        original: moving one without the other either
 *                                falsely claims durability or falsely drops it.
 *   mirroredVideoKey +           Copied as a PAIR. Dropping the key orphans the
 *     mirroredVideoAt            S3 object.
 *   hook / format / enrichedAt   Moved as a SET with the embedding, never
 *     + embedding                piecemeal — identical to the original.
 *                                `embedding` is `Unsupported("vector(1536)")`;
 *                                Prisma cannot touch it, so it's copied with
 *                                raw SQL exactly like the original's approach.
 *   viewCount/likeCount/         MAX across the group.
 *     commentCount
 *   discoveredAt                 MIN across the group. This is TrendVideo's
 *                                own "true discovery date" field (distinct
 *                                from `createdAt`, which is generic Prisma
 *                                bookkeeping) — worker/trend-enrich.ts
 *                                literally orders its enrichment queue by
 *                                `discoveredAt: "asc"`, so collapsing two
 *                                rows into the newer one's discoveredAt would
 *                                make a long-known video look freshly
 *                                discovered and jump the enrichment queue.
 *                                This is the direct analog of the original's
 *                                "createdAt MIN" rule, just under
 *                                TrendVideo's own name for that concept.
 *   videoMirrorAttemptedAt       MAX — keeps the failure cooldown honest,
 *                                same as the original.
 *   asrDeferredUntil             NULL if any row is un-deferred, same as the
 *                                original.
 *   unEnrichable + reason +       Cleared as a SET when any row is enrichable,
 *     unEnrichableCheckedAt       same as the original.
 *   thumbnailDeadAt + reason +   NULL (with its 3 companion fields) if ANY
 *     confirmedCount +           row in the group is currently alive
 *     lastAttemptAt              (thumbnailDeadAt === null). NOTE: this field
 *                                quartet also exists on PublicCreatorVideo,
 *                                but scripts/dedupe-public-creator-videos.ts
 *                                does not salvage it — an apparent gap in the
 *                                original worth flagging upstream (reported
 *                                separately; NOT fixed here, out of scope for
 *                                this task). TrendVideo gets the same
 *                                "liveness wins" treatment as retiredAt/
 *                                asrDeferredUntil/unEnrichable above: a row
 *                                independently confirmed alive should not be
 *                                shadowed by a stale sibling's dead-mark, and
 *                                public queries filter `thumbnailDeadAt: null`
 *                                directly (see the column's own doc comment).
 *
 * TrendVideo has NO analog of PublicCreatorVideo's `retiredAt` or
 * `lastMetricSyncAt` — those columns simply don't exist on this model, so
 * there is nothing to salvage for them (not an omission — confirmed against
 * the schema).
 *
 * nicheId / creatorHandle / postUrl / platform are NOT salvaged — they are
 * identity/provenance fields, not content, and (per the empirical check
 * above) already agree within every real-world group; the survivor simply
 * keeps its own values, with a mismatch warning as the fail-safe.
 *
 * ── RELATIONS INTO TrendVideo (enumerated by grepping the WHOLE schema for
 *    every `TrendVideo` / `trendVideoId` occurrence — this is the highest-
 *    risk part of the task, so this list is exhaustive, not "the obvious
 *    ones") ──────────────────────────────────────────────────────────────
 *
 *   1. TrendVideoMetric.trendVideoId — a REAL Prisma relation with
 *      `onDelete: Cascade`. This is NOT loose like the two below: deleting a
 *      loser TrendVideo row would silently cascade-delete its engagement
 *      timeseries. Repointed (not merely checked) inside the same
 *      transaction as the delete, same ordering reason as everything else
 *      here — repoint BEFORE delete so no window exists where the FK points
 *      at a row about to disappear. (Production probe: 0 duplicate-group
 *      rows currently carry any TrendVideoMetric — Instagram TrendVideo rows
 *      come from the seed-from-creators route, which never creates a metric
 *      sample, only `lib/inspiration/ingest.ts`'s TikTok path does. Repointed
 *      anyway: the relation is real, and "currently zero" is a fact about
 *      today's data, not a guarantee for the run at apply time.)
 *
 *   2. ScheduledPost.referenceVideoId (where referenceVideoType =
 *      'TREND_VIDEO') — loose by design (enum `ReferenceVideoType`, see
 *      schema.prisma's own comment: "no FK because the row in TrendVideo /
 *      PublicCreatorVideo can be deleted by ingestion churn"). Repointed
 *      loser → survivor, identical to the original's ScheduledPost handling.
 *
 *   3. SapientScan.sourceId (where source = 'TREND_VIDEO') — loose by design
 *      (`source` is a plain String, not an enum/relation — "FK-ish id... not
 *      a hard relation" per its own schema comment). Repointed loser →
 *      survivor, identical to the original's SapientScan handling.
 *
 *   Considered and INTENTIONALLY NOT repointed:
 *     - TrendAskQuery.citations (Json) — an explicitly-documented immutable
 *       SNAPSHOT of pgvector retrieval context "captured at creation time...
 *       never re-derivable from the answer text alone". It is read-only
 *       history, not a live reference; the original PCV script has no
 *       equivalent action for it either (ScheduledPost.referenceVideoSnapshot
 *       is the same pattern there — only the live `referenceVideoId` is
 *       repointed, never the frozen snapshot fields).
 *     - TranscriptCache.sourceId/sourceType — schema comment says
 *       "provenance only — which row first produced this transcript"; the
 *       actual cache lookup key is `mediaKey` (derived from postUrl), and a
 *       grep of every read site (lib/inspiration/transcript-lookup.ts) shows
 *       sourceId is written but never dereferenced back to TrendVideo/
 *       PublicCreatorVideo by id anywhere. Orphaning it after a merge is
 *       harmless by the same reasoning the original script implicitly
 *       relies on (it doesn't touch this table either).
 *
 * ── TrendingFormatExampleVideo (106 rows) — CHECKED, NOT FIXED HERE ───────
 * It DOES show the float64-lossy signature (46/105 Instagram rows
 * round-trip through `String(Number(id)) === id`) and DOES have duplicate-
 * shortcode groups (28, in production). But it is architecturally different
 * from PublicCreatorVideo/TrendVideo and does NOT share their exact code
 * path, so it is out of scope per this task's instructions:
 *
 *   - There is no unique constraint at all on this model (not even
 *     (platform, platformVideoId)) and no automatic dual-ingestion-path
 *     upsert. Each row is created ONCE from an admin-pasted URL
 *     (createTrendingFormat/updateTrendingFormat) and its platformVideoId is
 *     overwritten IN PLACE by a single async worker fetch
 *     (worker/example-video.ts → fetchSingleVideo → RapidAPI, the same
 *     provider, hence the same pre-fix float64 rounding showing up in
 *     historical rows — but via ONE fetch per row, not two competing paths).
 *   - Of the 28 duplicate-shortcode groups found, 24 are two/three rows
 *     created in the SAME `createTrendingFormat` call for the SAME format
 *     (identical createdAt to the millisecond) — i.e. the admin's
 *     `exampleVideoUrls` input literally listed the same post URL more than
 *     once, a data-entry duplicate, not a systemic id-derivation bug. The
 *     remaining 4 span two different TrendingFormat rows entirely, which may
 *     be a deliberate curatorial reuse of the same example video across two
 *     formats rather than an accidental duplicate.
 *   - Merging here would also need to reconcile per-format `sortOrder` and
 *     decide whether cross-format reuse is a duplicate to remove at all —
 *     a product decision this script has no basis to make silently.
 *
 * This is reported to the coordinator as a finding, not acted on.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import {
  igShortcodeToPk,
  extractIgShortcodeFromUrl,
} from "@/lib/scrape/pfm-preferred";
import type { Prisma } from "@prisma/client";

function argValue(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

/** The columns the merge reads. Note `embedding` is absent — see below. */
const ROW_SELECT = {
  id: true,
  nicheId: true,
  creatorHandle: true,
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
  discoveredAt: true,
  transcript: true,
  hook: true,
  format: true,
  enrichedAt: true,
  asrDeferredUntil: true,
  unEnrichable: true,
  unEnrichableReason: true,
  unEnrichableCheckedAt: true,
  createdAt: true,
} as const;

export type Row = Prisma.TrendVideoGetPayload<{ select: typeof ROW_SELECT }>;

/** Non-null max helper (dates). */
function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

export interface GroupPlan {
  shortcode: string;
  canonicalId: string;
  survivor: Row;
  losers: Row[];
  /** Survivor's platformVideoId needs rewriting to the canonical id. */
  rewriteId: boolean;
  /** Field-level salvage the survivor gains from the losers. */
  salvage: Prisma.TrendVideoUpdateInput;
  salvagedFields: string[];
  /** Loser ids whose embedding should be copied (survivor has none). */
  embeddingDonorId: string | null;
  /** True when the group's rows disagree on nicheId — never auto-resolved. */
  nicheMismatch: boolean;
  /** True when the group's rows disagree on creatorHandle — never auto-resolved. */
  handleMismatch: boolean;
}

/**
 * Pure planning function for one duplicate-shortcode group — no I/O, no
 * Prisma calls. Extracted so the survivor-selection and salvage rules can be
 * exercised directly against synthetic fixtures (see
 * scripts/__tests__/dedupe-trend-videos-plan.test.ts) without touching the
 * database — every rule documented in this file's module docstring is
 * mutation-tested there, including branches production data doesn't
 * currently exercise (thumbnailUrl/mirroredVideoKey pairs, the hook+format+
 * enrichedAt set, asrDeferredUntil/unEnrichable/thumbnailDeadAt liveness,
 * no-canonical-holder rewrite, and nicheId/creatorHandle mismatch detection).
 */
export function buildGroupPlan(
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

  const nicheMismatch = new Set(g.map((r) => r.nicheId)).size > 1;
  const handleMismatch = new Set(g.map((r) => r.creatorHandle)).size > 1;

  const salvage: Prisma.TrendVideoUpdateInput = {};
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

  // True discovery date — MIN across the group (drives the enrich
  // worker's FIFO queue order; see docstring).
  const minDiscovered = g.reduce(
    (m, r) => (r.discoveredAt < m ? r.discoveredAt : m),
    survivor.discoveredAt,
  );
  if (minDiscovered < survivor.discoveredAt) {
    salvage.discoveredAt = minDiscovered;
    note("discoveredAt");
  }

  // Most recent mirror attempt wins.
  const maxAttempt = g.reduce<Date | null>(
    (m, r) => maxDate(m, r.videoMirrorAttemptedAt),
    null,
  );
  if (
    maxAttempt &&
    (!survivor.videoMirrorAttemptedAt ||
      maxAttempt > survivor.videoMirrorAttemptedAt)
  ) {
    salvage.videoMirrorAttemptedAt = maxAttempt;
    note("videoMirrorAttemptedAt");
  }

  // Liveness: if ANY copy is un-deferred/enrichable/alive, the merged row is too.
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
  if (survivor.thumbnailDeadAt && g.some((r) => r.thumbnailDeadAt === null)) {
    salvage.thumbnailDeadAt = null;
    salvage.thumbnailDeadReason = null;
    salvage.thumbnailDeadConfirmedCount = 0;
    salvage.thumbnailDeadLastAttemptAt = null;
    note("thumbnailDeadAt→null");
  }

  return {
    shortcode,
    canonicalId,
    survivor,
    losers,
    rewriteId: survivor.platformVideoId !== canonicalId,
    salvage,
    salvagedFields,
    embeddingDonorId,
    nicheMismatch,
    handleMismatch,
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
  const nicheFilter = argValue("niche");

  console.log(
    `[dedupe-tv] mode: ${apply ? "APPLY (writing)" : "DRY RUN — read-only, no writes"}`,
  );

  const rows = await prisma.trendVideo.findMany({
    where: {
      platform: "INSTAGRAM",
      ...(nicheFilter ? { nicheId: nicheFilter } : {}),
    },
    select: ROW_SELECT,
    orderBy: { createdAt: "asc" },
  });
  console.log(`[dedupe-tv] scanned ${rows.length} Instagram rows`);

  // ── Group by shortcode (GLOBAL identity — see docstring above) ──────────
  const groups = new Map<string, Row[]>();
  let noShortcode = 0;
  for (const r of rows) {
    const sc = extractIgShortcodeFromUrl(r.postUrl);
    if (!sc || !igShortcodeToPk(sc)) {
      noShortcode++;
      continue;
    }
    const g = groups.get(sc);
    if (g) g.push(r);
    else groups.set(sc, [r]);
  }
  if (noShortcode > 0) {
    console.log(
      `[dedupe-tv] ${noShortcode} row(s) had no decodable shortcode in postUrl — SKIPPED (never merged, never deleted)`,
    );
  }

  const dupKeys = [...groups.entries()].filter(([, g]) => g.length > 1);
  console.log(`[dedupe-tv] duplicate groups: ${dupKeys.length}`);

  // ── Which rows already carry an embedding? (pgvector — raw SQL only) ─────
  const dupRowIds = dupKeys.flatMap(([, g]) => g.map((r) => r.id));
  const withEmbedding = new Set<string>();
  if (dupRowIds.length > 0) {
    const hits = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM "TrendVideo"
      WHERE id = ANY(${dupRowIds}::text[]) AND embedding IS NOT NULL
    `;
    for (const h of hits) withEmbedding.add(h.id);
  }
  console.log(
    `[dedupe-tv] rows in duplicate groups: ${dupRowIds.length} (${withEmbedding.size} carry a pgvector embedding)`,
  );

  // ── Build the plan ───────────────────────────────────────────────────────
  const plans: GroupPlan[] = dupKeys.map(([shortcode, g]) =>
    buildGroupPlan(shortcode, g, withEmbedding),
  );

  const selected = limit ? plans.slice(0, limit) : plans;

  // ── Inbound references ───────────────────────────────────────────────────
  const loserIds = selected.flatMap((p) => p.losers.map((l) => l.id));
  const schedRefs = loserIds.length
    ? await prisma.scheduledPost.findMany({
        where: {
          referenceVideoType: "TREND_VIDEO",
          referenceVideoId: { in: loserIds },
        },
        select: { id: true, referenceVideoId: true },
      })
    : [];
  const sapientRefs = loserIds.length
    ? await prisma.sapientScan.findMany({
        where: { source: "TREND_VIDEO", sourceId: { in: loserIds } },
        select: { id: true, sourceId: true },
      })
    : [];
  const metricRefs = loserIds.length
    ? await prisma.trendVideoMetric.findMany({
        where: { trendVideoId: { in: loserIds } },
        select: { id: true, trendVideoId: true },
      })
    : [];

  // ── Report ───────────────────────────────────────────────────────────────
  const surplus = selected.reduce((n, p) => n + p.losers.length, 0);
  const salvageTally = new Map<string, number>();
  for (const p of selected)
    for (const f of p.salvagedFields)
      salvageTally.set(f, (salvageTally.get(f) ?? 0) + 1);

  const nicheMismatches = selected.filter((p) => p.nicheMismatch);
  const handleMismatches = selected.filter((p) => p.handleMismatch);

  console.log("");
  console.log("──────── MERGE PLAN ────────");
  console.log(`groups to merge                 : ${selected.length}`);
  console.log(`rows to DELETE                  : ${surplus}`);
  console.log(
    `survivors needing an id rewrite : ${selected.filter((p) => p.rewriteId).length}`,
  );
  console.log(`ScheduledPost refs to repoint   : ${schedRefs.length}`);
  console.log(`SapientScan refs to repoint     : ${sapientRefs.length}`);
  console.log(`TrendVideoMetric refs to repoint: ${metricRefs.length}`);
  console.log("");
  console.log(
    "field salvage (groups where the survivor gains a loser's value):",
  );
  if (salvageTally.size === 0) console.log("  (none)");
  for (const [f, n] of [...salvageTally.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${f.padEnd(34)} ${n}`);
  }

  if (nicheMismatches.length > 0 || handleMismatches.length > 0) {
    console.log("");
    console.log(
      "⚠ IDENTITY MISMATCHES (never auto-resolved — survivor keeps its own value):",
    );
    console.log(
      `  groups spanning >1 nicheId       : ${nicheMismatches.length}`,
    );
    console.log(
      `  groups spanning >1 creatorHandle : ${handleMismatches.length}`,
    );
    for (const p of [...nicheMismatches, ...handleMismatches].slice(0, 20)) {
      console.log(
        `  ${p.shortcode}: niches=[${[...new Set([p.survivor, ...p.losers].map((r) => r.nicheId))].join(",")}] ` +
          `handles=[${[...new Set([p.survivor, ...p.losers].map((r) => r.creatorHandle))].join(",")}]`,
      );
    }
  }

  console.log("");
  console.log("sample groups:");
  for (const p of selected.slice(0, verbose ? selected.length : 20)) {
    console.log(
      `  ${p.shortcode} keep=${p.survivor.platformVideoId}${p.rewriteId ? ` →REWRITE→ ${p.canonicalId}` : " (canonical)"} ` +
        `drop=[${p.losers.map((l) => l.platformVideoId).join(", ")}]` +
        (p.salvagedFields.length
          ? ` salvage=[${p.salvagedFields.join(",")}]`
          : ""),
    );
  }

  if (!apply) {
    console.log("");
    console.log(
      `[dedupe-tv] DRY RUN complete — 0 rows written, 0 rows deleted.\n` +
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
        // 1. Repoint every inbound reference BEFORE the delete, so no window
        //    exists where a reference points at a deleted row. TrendVideoMetric
        //    is a REAL FK (onDelete: Cascade) — repointing it here is what
        //    prevents the cascade from silently destroying timeseries history;
        //    ScheduledPost/SapientScan are loose-by-design but repointed for
        //    the same reason the original script repoints their PCV analogs.
        const s = await tx.scheduledPost.updateMany({
          where: {
            referenceVideoType: "TREND_VIDEO",
            referenceVideoId: { in: loserIdsForGroup },
          },
          data: { referenceVideoId: p.survivor.id },
        });
        const sc = await tx.sapientScan.updateMany({
          where: {
            source: "TREND_VIDEO",
            sourceId: { in: loserIdsForGroup },
          },
          data: { sourceId: p.survivor.id },
        });
        const tvm = await tx.trendVideoMetric.updateMany({
          where: { trendVideoId: { in: loserIdsForGroup } },
          data: { trendVideoId: p.survivor.id },
        });
        repointed += s.count + sc.count + tvm.count;

        // 2. Salvage the losers' Prisma-visible columns onto the survivor.
        if (Object.keys(p.salvage).length > 0) {
          await tx.trendVideo.update({
            where: { id: p.survivor.id },
            data: p.salvage,
          });
        }

        // 3. Salvage the pgvector embedding — Prisma cannot express this.
        if (p.embeddingDonorId) {
          await tx.$executeRaw`
            UPDATE "TrendVideo" AS s
            SET embedding = d.embedding
            FROM "TrendVideo" AS d
            WHERE s.id = ${p.survivor.id} AND d.id = ${p.embeddingDonorId}
          `;
          embeddingsCopied++;
        }

        // 4. Delete the losers FIRST, then rewrite the survivor's id — the
        //    other order would collide on (platform, platformVideoId) when a
        //    loser still holds the canonical id.
        const del = await tx.trendVideo.deleteMany({
          where: { id: { in: loserIdsForGroup } },
        });
        deleted += del.count;

        if (p.rewriteId) {
          await tx.trendVideo.update({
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
      "[dedupe-tv] fatal:",
      err instanceof Error ? err.message : err,
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
