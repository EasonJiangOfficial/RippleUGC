-- Add provider routing fields to ConnectedAccount.
--
-- Background: while Meta + TikTok app reviews are pending, non-admin users
-- post through a third-party publishing API (Post for Me). Admin + reviewer
-- accounts still post through our own Meta/TikTok apps directly. One
-- ConnectedAccount row is locked to one provider — the choice is made at
-- OAuth-connect time.
--
-- Backfill: every row that existed before this migration was created via
-- direct OAuth. IG rows → META_DIRECT, TT rows → TIKTOK_DIRECT.

ALTER TABLE "ConnectedAccount"
  ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'META_DIRECT';

ALTER TABLE "ConnectedAccount"
  ADD COLUMN "providerAccountId" TEXT;

UPDATE "ConnectedAccount" SET "provider" = 'TIKTOK_DIRECT' WHERE "platform" = 'TIKTOK';
UPDATE "ConnectedAccount" SET "provider" = 'META_DIRECT'   WHERE "platform" = 'INSTAGRAM';

CREATE INDEX "ConnectedAccount_provider_idx" ON "ConnectedAccount"("provider");
