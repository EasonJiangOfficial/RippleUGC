-- Time-separation guard for the dead-thumbnail confirmation streak
-- (20260724120000_thumbnail_dead_state). Purely ADDITIVE — one nullable
-- timestamp column per model, no backfill, no rewrite of any existing row.
-- `ADD COLUMN` with no default is a metadata-only catalog change on
-- PostgreSQL 11+ (no table rewrite, no long lock). DO NOT run against a DB —
-- deploy is out-of-band (`prisma migrate deploy` runs in the Vercel
-- production build and the Railway release command, both BEFORE the new
-- code serves). Timestamp sorts after 20260724120000_thumbnail_dead_state.
--
-- Why: 20260724120000 requires THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED (3)
-- CONSECUTIVE confirmed-gone signals across separate invocations before a
-- row is marked dead, but nothing scheduled the confirmation script
-- (scripts/backfill-mirror-thumbnails.ts) to actually run it — this ships
-- alongside the cron that finally wires it up (worker/index.ts, housekeeping
-- role). Once scheduled, "separate invocations" alone is an insufficient
-- guard: nothing stopped 3 cron ticks (or a manually re-run backfill) from
-- landing within minutes of each other, which would confirm a transient
-- multi-hour outage (a CDN blip, a flaky provider response — both directly
-- observed this session) as PERMANENT death. thumbnailDeadLastAttemptAt
-- records when the CURRENT streak's last COUNTED confirmed-gone signal
-- landed; lib/inspiration/thumbnail-dead-state.ts's decideDeadStateUpdate
-- now refuses to advance the streak on a confirmed-gone signal within
-- THUMBNAIL_DEAD_MIN_ATTEMPT_SPACING_MS of it. NULL means "no counted
-- attempt yet in this streak" — reset to NULL alongside
-- thumbnailDeadConfirmedCount on every healed/indeterminate signal.
ALTER TABLE "PublicCreatorVideo" ADD COLUMN "thumbnailDeadLastAttemptAt" TIMESTAMP(3);
ALTER TABLE "TrendingFormatExampleVideo" ADD COLUMN "thumbnailDeadLastAttemptAt" TIMESTAMP(3);
ALTER TABLE "TrendVideo" ADD COLUMN "thumbnailDeadLastAttemptAt" TIMESTAMP(3);
