-- Discord: the auto-provisioned private-channel ledger.
--
-- WHY THIS EXISTS
-- The sweep in worker/discord-member-provision.ts auto-creates ONE private
-- support channel and ONE private editing channel per guild member, and grants
-- a creator/editor role. Nothing recorded which channels had already been
-- created, so the sweep had no way to be idempotent — every tick would mint a
-- fresh pair for everybody, forever.
--
-- ⚠️ WHAT WAS DELIBERATELY *NOT* PORTED FROM THE V2 BRANCH
-- V2's version of this migration (20260803090000) ALSO re-added
-- "User"."discordUserId" and "discordLinkedAt". Those already shipped on main
-- in 20260809140000_discord_user_link. The V2 block was IF NOT EXISTS-guarded
-- so it would not have crashed, but re-declaring another migration's columns
-- from a second file is how two branches end up disagreeing about who owns a
-- column. The block is stripped, and this file is timestamped to sort AFTER
-- 20260809140000 so the ordering states the dependency rather than hiding it.
--
-- ADDITIVE ONLY. One new table. No column is dropped, no type is changed, and
-- nothing is added to an existing table — so there is no backfill, no default
-- to invent for live rows, and no lock taken on anything production is reading.
--
-- "userId" is NULLABLE with ON DELETE SET NULL on purpose: the bot meets
-- Discord members who have no Ripple account at all, and deleting a Ripple
-- account must not erase the record of two channels that still exist in the
-- real server.

-- ─── 1. Provisioned private-channel ledger ──────────────────────────────────
CREATE TABLE "DiscordMemberProvision" (
    "id"               TEXT NOT NULL,
    "guildId"          TEXT NOT NULL,
    "discordUserId"    TEXT NOT NULL,
    "userId"           TEXT,
    "supportChannelId" TEXT,
    "editingChannelId" TEXT,
    "provisionedAt"    TIMESTAMP(3),
    "failedAttempts"   INTEGER NOT NULL DEFAULT 0,
    "lastError"        TEXT,
    "firstSeenAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt"           TIMESTAMP(3),
    "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"        TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscordMemberProvision_pkey" PRIMARY KEY ("id")
);

-- ⚠️ THIS INDEX IS THE FEATURE'S IDEMPOTENCE, NOT AN OPTIMISATION. It is what
-- makes a rejoin, a duplicate tick, or two worker replicas physically unable to
-- mint a second channel pair for one member. Removing it does not make the
-- sweep slower, it makes it create duplicate channels in a live guild.
CREATE UNIQUE INDEX "DiscordMemberProvision_guildId_discordUserId_key"
  ON "DiscordMemberProvision"("guildId", "discordUserId");

CREATE INDEX "DiscordMemberProvision_userId_idx"
  ON "DiscordMemberProvision"("userId");

CREATE INDEX "DiscordMemberProvision_guildId_provisionedAt_idx"
  ON "DiscordMemberProvision"("guildId", "provisionedAt");

ALTER TABLE "DiscordMemberProvision"
  ADD CONSTRAINT "DiscordMemberProvision_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── 2. Row-Level Security for the NEW table ────────────────────────────────
-- The baseline's catalog-driven RLS sweep ran at ITS apply time and cannot
-- cover a table created later, so a post-baseline table ships RLS-DISABLED and
-- exposed through the Supabase anon PostgREST API unless the SAME migration
-- enables it. See docs/SECURITY.md and prisma/__tests__/rls-new-table-guard.test.ts.
-- Named on its own statement (not a loop) so the static guard can see it.
ALTER TABLE "public"."DiscordMemberProvision" ENABLE ROW LEVEL SECURITY;

-- The REVOKEs must be role-guarded: `anon`/`authenticated` exist only on
-- Supabase, and the chain must also replay on a plain Postgres (the shadow
-- database, the integration harness, a clean-room rebuild).
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'DiscordMemberProvision');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'DiscordMemberProvision');
  END IF;
END $$;
