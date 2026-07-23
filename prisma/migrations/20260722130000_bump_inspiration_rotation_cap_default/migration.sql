-- Bump the default inspiration-rotation per-run cap
-- (SiteSettings.inspirationMaxScrapePerRun) from 100 to 150.
--
-- The cap is a PER-RUN limit on the stray-creator rotation tick
-- (worker/refresh-orchestrator-tick.ts runInspirationRefreshJob), not a
-- rotation-wide total: every tick takes up to `cap` oldest-scraped stray
-- creators. With the current stray-creator pool (108) already above the old
-- default (100), the cap saturated on EVERY tick, firing a daily
-- INSPIRATION_ROTATION_SATURATED WARN (lib/alerts/registry.ts) forever — the
-- next tick's rotation can never fully drain a backlog bigger than the cap.
--
-- STRICTLY ADDITIVE — only the column default + the pre-existing seeded
-- "default" row change. A DEFAULT change alone never rewrites existing rows
-- (see 20260722000000_wise_launch_gate's identical pattern for
-- wisePayoutsEnabled), so the explicit UPDATE below is load-bearing. Guarded
-- on the OLD default value (100) so an admin who has already deliberately
-- customized this setting (e.g. lowered it for scrape-cost reasons) is never
-- silently overwritten — only an UNTOUCHED stock row gets bumped.
--
-- NEVER run against a live DB by this unit — validated with `prisma validate`
-- + `prisma generate` only.

ALTER TABLE "SiteSettings" ALTER COLUMN "inspirationMaxScrapePerRun" SET DEFAULT 150;

UPDATE "SiteSettings"
   SET "inspirationMaxScrapePerRun" = 150
 WHERE "id" = 'default'
   AND "inspirationMaxScrapePerRun" = 100;
