-- Org-level (brand/community) MASTER feature toggles: disabling either hides
-- the corresponding nav item AND puts the feature out of effect (generation
-- / sending / pages), not just the UI. Both default TRUE so every existing
-- brand/community row keeps the current (both-enabled) behavior; only an org
-- owner explicitly turning one off in Settings flips it. Additive, no
-- backfill needed. NOT the same column as BrandTeamMember.roadmapAlertsEnabled
-- (a per-member notify opt-in, unrelated).
ALTER TABLE "User" ADD COLUMN "roadmapEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "User" ADD COLUMN "alertsEnabled" BOOLEAN NOT NULL DEFAULT true;
