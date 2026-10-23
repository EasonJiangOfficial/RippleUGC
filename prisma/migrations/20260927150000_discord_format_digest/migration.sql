-- CreateTable
CREATE TABLE "DiscordFormatDigest" (
    "id" TEXT NOT NULL,
    "feedConfigId" TEXT NOT NULL,
    "day" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CLAIMED',
    "formatIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "discordMessageId" TEXT,
    "lastErrorKind" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "DiscordFormatDigest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DiscordFormatDigest_feedConfigId_day_key" ON "DiscordFormatDigest"("feedConfigId", "day");

-- AddForeignKey
ALTER TABLE "DiscordFormatDigest" ADD CONSTRAINT "DiscordFormatDigest_feedConfigId_fkey" FOREIGN KEY ("feedConfigId") REFERENCES "DiscordTrendingFeedConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ROW LEVEL SECURITY (REQUIRED, docs/SECURITY.md): same role-guarded idiom as
-- 20260815130000_discord_trending_drops_spine. No policy: only the owner role
-- the app and worker connect as can read or write this ledger.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;
  ALTER TABLE "public"."DiscordFormatDigest" ENABLE ROW LEVEL SECURITY;
  IF has_anon THEN
    REVOKE ALL ON TABLE "public"."DiscordFormatDigest" FROM anon;
  END IF;
  IF has_auth THEN
    REVOKE ALL ON TABLE "public"."DiscordFormatDigest" FROM authenticated;
  END IF;
END $$;
