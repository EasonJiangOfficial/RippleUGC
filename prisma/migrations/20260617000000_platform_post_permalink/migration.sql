-- Canonical public post URL captured at sync time (IG Graph `permalink`,
-- PFM `platform_url`). Nullable on purpose: legacy rows and direct
-- TikTok/YouTube syncs construct their URLs from id + username instead.
-- Additive + guarded so drift-safe re-application can never fail.
ALTER TABLE "PlatformPost" ADD COLUMN IF NOT EXISTS "permalinkUrl" TEXT;
