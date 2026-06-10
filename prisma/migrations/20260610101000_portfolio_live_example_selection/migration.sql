-- Additive, guarded: persist the creator's connected-account SELECTION for
-- account-driven Example-UGC videos (account ids + a live flag + the owning
-- Ripple user). The selection persists — the videos themselves are re-derived
-- on every brief build and on every live-endpoint request, never frozen.
-- Existing rows default to "live examples off" and are unaffected.
ALTER TABLE "Portfolio" ADD COLUMN IF NOT EXISTS "liveExamplesEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Portfolio" ADD COLUMN IF NOT EXISTS "liveExampleAccountIds" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "Portfolio" ADD COLUMN IF NOT EXISTS "liveExampleUserId" TEXT;
