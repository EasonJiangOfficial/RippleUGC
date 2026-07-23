-- Required platforms (owner request 2026-07-22): brand-set subset of Platform
-- a campaign requires a creator to post to. Additive, defaulted empty — no
-- behavior change for existing rows (empty = no requirement).
ALTER TABLE "Campaign" ADD COLUMN     "requiredPlatforms" "Platform"[] NOT NULL DEFAULT ARRAY[]::"Platform"[];
