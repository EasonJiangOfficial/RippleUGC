-- Inspiration source ORIGIN marker — separates a creator's own manually-added
-- accounts (TRACKED CREATORS) from the campaign-mates auto-synced by the
-- brand/group inspiration sync (SAME-CAMPAIGN CREATORS).
--
-- Background (#190): grouping campaigns floods a creator's single inspiration
-- list with every campaign-mate's own social accounts (e.g. Phrasly showed 6
-- members' accounts). We tag each row so the UI can render two labeled sections
-- instead of one mixed list.
--
--   MANUAL   = row created by the /api/campaigns/[id]/inspiration POST "Add" flow
--   CAMPAIGN = row created by syncGroupInspirationForCreator /
--              syncBrandInspirationForCreator / reconcileAllBrandInspirations
--
-- Additive + non-destructive: adds an enum type + a NOT NULL column with a
-- constant default (a metadata-only ADD COLUMN in Postgres 11+), then backfills.

CREATE TYPE "InspirationOrigin" AS ENUM ('MANUAL', 'CAMPAIGN');

-- Default CAMPAIGN: existing rows start in the auto section, matching the task
-- requirement that pre-existing (Phrasly) rows backfill to CAMPAIGN so the
-- creator's manual "Tracked" list is EMPTY until they add one themselves.
ALTER TABLE "InspirationSource"
  ADD COLUMN "origin" "InspirationOrigin" NOT NULL DEFAULT 'CAMPAIGN';

-- Backfill MANUAL for the genuinely manually-added rows. Heuristic: the auto
-- sync ONLY ever references the connected accounts of real Ripple creators, so
-- any InspirationSource whose PublicCreator (platform + username) does NOT match
-- ANY ConnectedAccount is a hand-entered competitor account -> MANUAL. Rows that
-- DO match a connected account were (almost certainly) produced by the sync and
-- correctly stay CAMPAIGN. Case-insensitive match because PublicCreator.username
-- preserves the connected account's original casing.
--
-- NOTE (edge case, intentionally accepted): if a creator manually tracked an
-- account that also happens to be some Ripple creator's connected handle, that
-- row backfills to CAMPAIGN and shows under SAME-CAMPAIGN instead of TRACKED.
-- Rare and self-healing — re-adding via the Add flow re-stamps it MANUAL.
UPDATE "InspirationSource" s
SET "origin" = 'MANUAL'
WHERE s."publicCreatorId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "PublicCreator" pc
    JOIN "ConnectedAccount" ca
      ON ca."platform" = pc."platform"
     AND lower(ca."username") = lower(pc."username")
    WHERE pc."id" = s."publicCreatorId"
  );
