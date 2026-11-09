-- An opt-in destination and the most recent Discord delivery claim.
ALTER TABLE "CampaignMessaging"
  ADD COLUMN "leaderboardChannelId" TEXT,
  ADD COLUMN "leaderboardChannelName" TEXT,
  ADD COLUMN "leaderboardGuildId" TEXT,
  ADD COLUMN "leaderboardConfiguredAt" TIMESTAMP(3),
  ADD COLUMN "leaderboardDeliverySlot" TEXT,
  ADD COLUMN "leaderboardDeliveryState" TEXT,
  ADD COLUMN "leaderboardAttemptedAt" TIMESTAMP(3),
  ADD COLUMN "leaderboardLastSentAt" TIMESTAMP(3);
