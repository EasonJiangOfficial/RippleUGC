-- Creator onboarding roadmap: admin-editable CONTENT overrides.
--
-- A sparse JSON blob on the SiteSettings singleton, defaulting to '{}' so every
-- existing row renders exactly today's hardcoded roadmap. See the schema
-- docblock on SiteSettings.creatorRoadmapOverrides for why this is a blob and
-- not a table of step rows.
--
-- IF NOT EXISTS per this repo's migration convention: several environments run
-- migrations out of order against a database that already has the column.
ALTER TABLE "SiteSettings"
  ADD COLUMN IF NOT EXISTS "creatorRoadmapOverrides" JSONB NOT NULL DEFAULT '{}';
