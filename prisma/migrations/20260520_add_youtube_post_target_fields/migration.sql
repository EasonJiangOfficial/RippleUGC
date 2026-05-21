-- Add YouTube per-post settings to PostTarget.
--
-- Background: full YouTube support routes USER/ADMIN posts through Post for
-- Me and reviewer posts through the direct YouTube Data API. Both paths need
-- per-post metadata the user selects in the planner — title, privacy status,
-- category, and the COPPA "made for kids" flag.
--
-- All columns are nullable / defaulted so existing rows stay valid. The
-- posts API validates that every YOUTUBE target has a title + an explicit
-- made-for-kids choice at creation time (COPPA — no silent default).
--
--   youtubeTitle        — video title (≤ 100 chars; prefilled from caption)
--   youtubePrivacy      — "public" | "unlisted" | "private" (YouTube Data API
--                         privacyStatus values; also PFM's privacy_status enum)
--   youtubeCategoryId    — YouTube videoCategory id (e.g. "22" People & Blogs).
--                         Used only on the direct path; PFM has no category field.
--   youtubeMadeForKids   — COPPA self-declared made-for-kids flag.

ALTER TABLE "PostTarget"
  ADD COLUMN "youtubeTitle" TEXT,
  ADD COLUMN "youtubePrivacy" TEXT,
  ADD COLUMN "youtubeCategoryId" TEXT,
  ADD COLUMN "youtubeMadeForKids" BOOLEAN;
