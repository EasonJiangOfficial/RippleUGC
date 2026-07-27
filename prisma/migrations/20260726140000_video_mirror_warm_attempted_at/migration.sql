-- `videoMirrorWarmAttemptedAt` — the failure cooldown for SPECULATIVE
-- (pre-play, "warm-at-ingest") video mirroring, kept deliberately separate
-- from the existing `videoMirrorAttemptedAt`.
--
-- WHY A SECOND COLUMN RATHER THAN REUSING THE FIRST — this is the single
-- correctness property that makes warm mirroring safe to turn on at all.
--
-- `lib/inspiration/video-mirror.ts#shouldEnqueueVideoMirror` reads
-- `videoMirrorAttemptedAt` as "a previous mirror attempt failed and we are
-- still inside MIRROR_FAILURE_COOLDOWN_MS (24h)". The play route turns that
-- into a TERMINAL answer — `unavailable` / `tiktok-mirror-failed`, the
-- dead-end panel — with NO live attempt made at all. That is the right
-- contract for a failure a real user just witnessed, and completely the wrong
-- one for a failure nobody witnessed.
--
-- Warm mirroring runs speculatively against rows nobody has clicked, and its
-- measured post-retry failure rate is ~2.4% (p=0.31) to ~6.0% (p=0.245). Had
-- warm failures written the existing column, ONE backfill pass over the cold
-- TikTok corpus (~3,700 rows) would have stamped roughly 90–225 rows into an
-- instant 24-hour dead end for every real user — strictly WORSE than leaving
-- them cold, since a cold row at least tries when clicked. Warming would then
-- have made the product worse in exactly the cases it failed to help.
--
-- The two cooldowns are therefore asymmetric, and the asymmetry runs one way
-- only:
--   * the WARM selector (lib/inspiration/warm-mirror.ts) honours BOTH columns,
--     so a warm pass does not re-burn ~3.2 metered RapidAPI calls on a row it
--     just failed — this is also what makes the backfill script genuinely
--     resumable rather than merely restartable;
--   * `shouldEnqueueVideoMirror` — the live play path — ignores this new
--     column ENTIRELY, so a warm failure leaves the row exactly as playable as
--     it found it.
--
-- STRICTLY ADDITIVE and lock-cheap: three nullable TIMESTAMP(3) columns, no
-- default, no constraint, no index, no backfill. On PostgreSQL 11+ adding a
-- nullable column with no default is a catalog-only change — it does not
-- rewrite the table and takes only a brief ACCESS EXCLUSIVE lock, which
-- matters because PublicCreatorVideo holds ~13k rows and TrendVideo ~3.7k.
-- NULL means "no warm attempt has ever failed for this row", which is the
-- correct reading for every pre-existing row.
--
-- NEVER run against a live DB by the authoring unit — validated with
-- `prisma validate` + `prisma generate` only. Vercel's build runs
-- `prisma migrate deploy`.

-- AlterTable
ALTER TABLE "PublicCreatorVideo" ADD COLUMN     "videoMirrorWarmAttemptedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TrendVideo" ADD COLUMN     "videoMirrorWarmAttemptedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TrendingFormatExampleVideo" ADD COLUMN     "videoMirrorWarmAttemptedAt" TIMESTAMP(3);
