-- Discord trending-video drops — schema spine (U1 of
-- tmp/PLAN-discord-trending-drops.md). Two new tables + one kill-switch
-- column. Purely additive: no backfill, no data touched.
--
-- DiscordTrendingFeedConfig.channelId is UNIQUE so at most one feed can ever
-- target a channel — see the model's doc comment in schema.prisma for why
-- (a second config on the same channel would double-post; re-pointing a
-- config must not replay the whole backlog).
--
-- DiscordTrendDelivery is the idempotency ledger AND the durable resume
-- state for one video's post: @@unique([feedConfigId, mediaIdentity]) is
-- the claim-then-send race guard (a concurrent claimer gets P2002), and
-- mediaIdentity is derived from the post's URL (lib/inspiration/media-key.ts)
-- rather than any row id, so it bridges TrendVideo + PublicCreatorVideo onto
-- one identity and survives a source row being deleted/recreated.
--
-- SiteSettings.trendingDropsEnabled is the platform kill switch (plan §7),
-- default FALSE — shipping this migration must not start posting anywhere.

-- CreateEnum
CREATE TYPE "DiscordTrendDeliveryStatus" AS ENUM ('CLAIMED', 'EMBED_SENT', 'AWAITING_TRANSCRIPT', 'THREAD_CREATED', 'COMPLETE', 'RETRYABLE', 'BLOCKED_PERMISSION', 'FAILED_TERMINAL', 'UNKNOWN_SEND_RESULT');

-- AlterTable
ALTER TABLE "SiteSettings" ADD COLUMN     "trendingDropsEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "DiscordTrendingFeedConfig" (
    "id" TEXT NOT NULL,
    "brandId" TEXT,
    "channelId" TEXT NOT NULL,
    "channelName" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "cadence" TEXT NOT NULL DEFAULT 'DAILY',
    "maxPerDrop" INTEGER NOT NULL DEFAULT 3,
    "recencyDays" INTEGER NOT NULL DEFAULT 14,
    "lastDropDay" INTEGER,
    "lastDropAt" TIMESTAMP(3),
    "blockedAt" TIMESTAMP(3),
    "blockedReason" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscordTrendingFeedConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscordTrendDelivery" (
    "id" TEXT NOT NULL,
    "feedConfigId" TEXT NOT NULL,
    "mediaIdentity" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "postUrl" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" "DiscordTrendDeliveryStatus" NOT NULL DEFAULT 'CLAIMED',
    "failedPhase" TEXT,
    "nonce" TEXT NOT NULL,
    "discordMessageId" TEXT,
    "threadId" TEXT,
    "chunkCount" INTEGER,
    "chunksSent" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastErrorKind" TEXT,
    "lastErrorCode" INTEGER,
    "lastErrorAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "DiscordTrendDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DiscordTrendingFeedConfig_channelId_key" ON "DiscordTrendingFeedConfig"("channelId");

-- CreateIndex
CREATE INDEX "DiscordTrendingFeedConfig_enabled_lastDropDay_idx" ON "DiscordTrendingFeedConfig"("enabled", "lastDropDay");

-- CreateIndex
CREATE INDEX "DiscordTrendingFeedConfig_brandId_idx" ON "DiscordTrendingFeedConfig"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscordTrendDelivery_feedConfigId_mediaIdentity_key" ON "DiscordTrendDelivery"("feedConfigId", "mediaIdentity");

-- CreateIndex
CREATE INDEX "DiscordTrendDelivery_status_nextAttemptAt_idx" ON "DiscordTrendDelivery"("status", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "DiscordTrendDelivery" ADD CONSTRAINT "DiscordTrendDelivery_feedConfigId_fkey" FOREIGN KEY ("feedConfigId") REFERENCES "DiscordTrendingFeedConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══ ROW LEVEL SECURITY (REQUIRED — docs/SECURITY.md) ═════════════════════
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its
-- `pg_tables WHERE rowsecurity = false` scan at ITS apply time — BEFORE these
-- two tables exist — and Prisma runs each migration exactly once. Without
-- this block both tables would deploy with RLS DISABLED and be exposed
-- through the Supabase anon PostgREST API.
-- `prisma/__tests__/rls-new-table-guard.test.ts` is the sentinel that refuses
-- to let a post-baseline CREATE TABLE ship without it.
--
-- WHAT AN ANON READ WOULD LEAK HERE: which channel in a customer's Discord
-- server a feed targets, and the full delivery history (postUrl, status,
-- error detail) of what Ripple has posted there. An anon WRITE would be
-- worse: forging a DiscordTrendDelivery row with a fabricated mediaIdentity
-- would silently suppress a real video from ever being posted (the unique
-- claim key would treat it as already-delivered).
--
-- Copies the baseline's role-existence-guarded idiom VERBATIM (see
-- 20260813120000_admin_account_connection). No POLICY is created,
-- deliberately: with RLS enabled and no policy, the tables are readable ONLY
-- by the owner/bypassrls role the app connects as — the Next Prisma client
-- and the Railway worker both connect that way.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['DiscordTrendingFeedConfig', 'DiscordTrendDelivery'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
