-- Incident 2026-06-11: the milestone column shipped without a backfill, so the
-- 06:45 UTC congrats cron treated every historical post as a fresh crossing and
-- flooded creators / exhausted the Resend email quota. Mark every existing post
-- as already congratulated at its current tier; only future growth crossings
-- email. Data-only, roll-forward safe, idempotent (safe to re-run): the guard
-- only ever RAISES the marker, never lowers or clears it. Intentionally covers
-- ALL posts — including disconnected accounts — so a later reconnect can't
-- resurrect a backlog of stale congrats.
DO $$
BEGIN
  -- Column guard: purely defensive. This migration sorts AFTER the
  -- 20260613000000 migration that adds "milestoneEmailedViews", so the
  -- column exists on every ordered replay; the guard keeps a drift reset or
  -- squashed history from ever exploding on a missing column.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'PlatformPost'
      AND column_name = 'milestoneEmailedViews'
  ) THEN
    RETURN;
  END IF;

  UPDATE "PlatformPost"
  SET "milestoneEmailedViews" = sub.tier
  FROM (
    SELECT id,
      CASE
        WHEN "viewCount" >= 1000000 THEN 1000000
        WHEN "viewCount" >= 500000  THEN 500000
        WHEN "viewCount" >= 100000  THEN 100000
        WHEN "viewCount" >= 50000   THEN 50000
        WHEN "viewCount" >= 10000   THEN 10000
        ELSE 5000
      END AS tier
    FROM "PlatformPost"
    WHERE "viewCount" >= 5000
  ) AS sub
  WHERE "PlatformPost".id = sub.id
    AND ("PlatformPost"."milestoneEmailedViews" IS NULL
         OR "PlatformPost"."milestoneEmailedViews" < sub.tier);
END $$;
