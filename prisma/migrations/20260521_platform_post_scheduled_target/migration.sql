-- Unify RippleUGC-published posts with tracked posts.
--
-- Additive only (drift-safe): a single new NULLABLE column on PlatformPost.
-- Every existing row stays valid — scraped / feed-synced PlatformPosts keep
-- a NULL scheduledPostTargetId. When RippleUGC's own publish path (worker /
-- retry-target) succeeds, it now mints a PlatformPost immediately and links
-- it back to the originating PostTarget via this column, so a post published
-- through RippleUGC is tracked (views / earnings / matching) identically to
-- a scraped post from the moment it goes live.
--
-- The column is UNIQUE (each target maps to at most one PlatformPost). The
-- FK uses ON DELETE SET NULL so deleting a PostTarget never cascades into
-- the PlatformPost — earnings history is preserved.

ALTER TABLE "PlatformPost"
  ADD COLUMN "scheduledPostTargetId" TEXT;

CREATE UNIQUE INDEX "PlatformPost_scheduledPostTargetId_key"
  ON "PlatformPost" ("scheduledPostTargetId");

ALTER TABLE "PlatformPost"
  ADD CONSTRAINT "PlatformPost_scheduledPostTargetId_fkey"
  FOREIGN KEY ("scheduledPostTargetId")
  REFERENCES "PostTarget" ("id")
  ON DELETE SET NULL
  ON UPDATE CASCADE;
