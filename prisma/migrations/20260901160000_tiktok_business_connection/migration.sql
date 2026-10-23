-- Post for Me ships TikTok as two connection types with two platform enums,
-- `tiktok` and `tiktok_business`. Record which one an account actually holds.
-- Additive and NULLABLE with NO backfill on purpose: NULL keeps its pre-column
-- meaning (the slug derived from `platform`, i.e. `tiktok`), so every already
-- connected account keeps publishing under the slug PFM issued it under.
ALTER TABLE "ConnectedAccount" ADD COLUMN "providerPlatformSlug" TEXT;

-- Permanent, per-user dismissal of the one-off "reconnect TikTok" announcement.
ALTER TABLE "User" ADD COLUMN "tiktokBusinessBannerDismissed" BOOLEAN NOT NULL DEFAULT false;
