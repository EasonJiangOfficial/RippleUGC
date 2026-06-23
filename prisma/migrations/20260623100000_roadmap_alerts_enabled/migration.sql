-- Per-team-member opt-in for roadmap manager alerts (instant completion + daily
-- overdue/inactive). Team members default OFF; the community owner is always
-- alerted (resolved separately). Additive Boolean default → back-compatible.
ALTER TABLE "BrandTeamMember" ADD COLUMN "roadmapAlertsEnabled" BOOLEAN NOT NULL DEFAULT false;
