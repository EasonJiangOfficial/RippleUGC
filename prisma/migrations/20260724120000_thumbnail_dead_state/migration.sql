-- Make "this thumbnail is permanently unrecoverable" an explicit, queryable
-- fact instead of an invisible blank tile.
--
-- Purely ADDITIVE — two nullable columns + one NOT NULL/DEFAULT 0 counter per
-- model, no backfill, no rewrite of any existing row. On PostgreSQL 11+
-- `ADD COLUMN` with either a constant DEFAULT or no default at all is a
-- metadata-only catalog change (no table rewrite, no long lock) — true for
-- `DEFAULT 0` exactly as it is for a bare nullable column. Timestamp sorts
-- after 20260724110000_thumbnail_mirrored_at. DO NOT run against a DB —
-- deploy is out-of-band (`prisma migrate deploy` runs in the Vercel
-- production build and the Railway release command, both BEFORE the new
-- code serves, so the columns exist by the time anything reads/writes them).
--
-- Why: lib/inspiration/heal-thumbnail.ts's self-healing thumbnail pipeline
-- (see thumbnailMirroredAt, added by 20260724110000) recovers thumbnails
-- that expire, but ~195-200 rows across TrendVideo / PublicCreatorVideo /
-- TrendingFormatExampleVideo are CONFIRMED dead — Instagram's RapidAPI
-- envelope explicitly reports `status: false` (the post is gone), or
-- TikTok's oEmbed endpoint returns HTTP 400 — and nothing filtered them, so
-- they rendered forever as blank grey tiles. Neither existing "this row is
-- broken" column applies here without corrupting the pipeline that owns it:
--   - PublicCreatorVideo.unEnrichable / unEnrichableReason is scoped to the
--     TRANSCRIPT-enrichment pipeline (populated by a different backfill,
--     scripts/backfill-missing-mediaurls.ts) and is read by NO public query
--     (verified across lib/inspiration/{trends,popular-creators,videos-list,
--     search}.ts) — reusing it for thumbnail death would silently start
--     excluding rows from the ENRICHMENT queue for an unrelated reason.
--   - TrendingFormatExampleVideo.fetchStatus records the row's ORIGINAL
--     ingestion outcome (listPublishedTrendingFormats already requires
--     fetchStatus = "OK" + a non-empty thumbnail) — a row that ingested
--     fine weeks ago and lost its image later still reads fetchStatus="OK"
--     forever; it is not re-checked.
--
-- thumbnailDeadAt is stamped ONLY after THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED
-- (lib/inspiration/thumbnail-dead-state.ts) SEPARATE recovery attempts each
-- independently get a genuine negative answer from the provider — never from
-- a single failure, a budget/quota denial, or a network hiccup (all of which
-- carry zero information about the post). thumbnailDeadConfirmedCount tracks
-- progress toward that threshold and resets to 0 on any non-confirming
-- signal; thumbnailDeadAt clears (a "way back") the moment a later attempt
-- actually recovers the thumbnail. Public-facing queries filter
-- `thumbnailDeadAt IS NULL`.
--
--   SELECT id FROM "TrendVideo" WHERE "thumbnailDeadAt" IS NOT NULL;
--
-- No index on thumbnailDeadAt: this is a low-cardinality boolean-ish filter
-- combined with other selective predicates (postedAt/isPopular/etc.) at every
-- call site, same reasoning as thumbnailMirroredAt's migration — an index
-- would add write cost on hot sync/heal paths for no meaningful read benefit
-- at current row counts.
ALTER TABLE "PublicCreatorVideo" ADD COLUMN "thumbnailDeadAt" TIMESTAMP(3);
ALTER TABLE "PublicCreatorVideo" ADD COLUMN "thumbnailDeadReason" TEXT;
ALTER TABLE "PublicCreatorVideo" ADD COLUMN "thumbnailDeadConfirmedCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "TrendingFormatExampleVideo" ADD COLUMN "thumbnailDeadAt" TIMESTAMP(3);
ALTER TABLE "TrendingFormatExampleVideo" ADD COLUMN "thumbnailDeadReason" TEXT;
ALTER TABLE "TrendingFormatExampleVideo" ADD COLUMN "thumbnailDeadConfirmedCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "TrendVideo" ADD COLUMN "thumbnailDeadAt" TIMESTAMP(3);
ALTER TABLE "TrendVideo" ADD COLUMN "thumbnailDeadReason" TEXT;
ALTER TABLE "TrendVideo" ADD COLUMN "thumbnailDeadConfirmedCount" INTEGER NOT NULL DEFAULT 0;
