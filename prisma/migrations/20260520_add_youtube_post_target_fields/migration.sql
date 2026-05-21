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

-- Backfill provider for pre-existing YouTube accounts.
--
-- The earlier 20260519_add_provider_to_connected_account migration only
-- backfilled INSTAGRAM → META_DIRECT and TIKTOK → TIKTOK_DIRECT, leaving
-- every YOUTUBE row stuck on the column default 'META_DIRECT'. Before this
-- feature shipped, YouTube accounts were always connected via direct Google
-- OAuth, so any existing YOUTUBE row must be YOUTUBE_DIRECT — otherwise the
-- provider abstraction would route its publish + sync through the Meta API.
UPDATE "ConnectedAccount"
  SET "provider" = 'YOUTUBE_DIRECT'
  WHERE "platform" = 'YOUTUBE' AND "provider" = 'META_DIRECT';
