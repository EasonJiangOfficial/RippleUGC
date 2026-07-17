-- Creator-written "About me" (Community Creator List — Feature 1).
--
-- ADDITIVE ONLY: two new NULLABLE columns on User (creatorHeadline VARCHAR(160),
-- creatorBio VARCHAR(1000)). No DEFAULT needed — a nullable column backfills to
-- NULL on every existing row, so this is zero-downtime and safe to
-- `migrate deploy` on prod. No DROP, no RENAME, no NOT-NULL-without-default.
--
-- These are CREATOR-OWNED, self-edited fields (GET/PATCH /api/user/profile,
-- self-scoped) surfaced on the community leader's creator-list card grid. They
-- are NEVER selected by a public marketplace endpoint. The User table predates
-- the RLS catch-up migrations, so no RLS/REVOKE stanza is added here — matching
-- how the recent User-column toggle migrations were written
-- (20260715020000_org_roadmap_alerts_toggles).
ALTER TABLE "User" ADD COLUMN "creatorHeadline" VARCHAR(160);
ALTER TABLE "User" ADD COLUMN "creatorBio" VARCHAR(1000);
