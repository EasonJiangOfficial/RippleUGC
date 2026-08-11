-- ⚠️ EVERY STATEMENT BELOW IS IDEMPOTENT, AND THAT IS LOAD-BEARING.
--
-- Measured against PRODUCTION on 2026-08-11 (read-only information_schema):
--   · "User"."discordUserId" / "discordLinkedAt"  ->  ALREADY EXIST
--   · "DiscordMemberProvision"                    ->  DOES NOT EXIST
--   · rows in _prisma_migrations for this name    ->  ZERO
--
-- ✅ CORRECTED 2026-08-11. An earlier version of this note blamed an "out of
-- band" manual ALTER. That was WRONG, and the real cause matters more:
--
--   `main` ships its OWN migration, 20260809140000_discord_user_link, which
--   adds "User"."discordUserId" and "discordLinkedAt". It IS recorded as
--   applied in production. THIS file (dated 0803, six days EARLIER) adds the
--   same two columns again, plus the table.
--
-- So the columns are duplicated across two branches, and because this file
-- sorts BEFORE main's, a V2 deploy replays it against a database where main's
-- migration already created those columns. `ADD COLUMN` on an existing column
-- aborts the whole migration with P3018. V2 has never deployed, so that failure
-- was waiting for the cutover rather than showing up in CI.
--
-- ⛔ DO NOT "FIX" THIS WITH `prisma migrate resolve --applied`. That records the
-- migration as done without running it, which would permanently skip creating
-- "DiscordMemberProvision" — the table lib/discord/provisioning.ts and
-- worker/discord-member-provision.ts both write to. The bug would surface at
-- runtime, in the worker, long after the deploy looked green.
--
-- Editing this SQL is safe precisely BECAUSE the bookkeeping row count is zero:
-- no environment has recorded a checksum for it, so there is nothing to drift
-- against. That will not be true once it deploys anywhere.
--
-- Discord: user identity link + auto-provisioned private-channel ledger.
--
-- WHY THIS EXISTS
-- Two owner asks land here: (1) gate auto-editing on being a member of the
-- Ripple Discord, and (2) auto-create a private support + editing channel pair
-- for every member who joins. Neither was possible before: the repo held NO
-- user->Discord mapping (the pre-existing /api/oauth/discord flow requests
-- `scope=bot`, an INSTALL grant that returns a guild_id and never identifies
-- the human), and nothing recorded which channels had already been created.
--
-- 1) "User"."discordUserId" / "discordLinkedAt"
--    Additive nullable columns on an already-RLS-enabled table — an
--    ALTER TABLE ADD COLUMN needs no RLS DO-block (same as
--    20260723060000_join_discord_dismissed). No backfill and no default: every
--    existing row is legitimately "not linked". The UNIQUE index is
--    NULL-tolerant in the Postgres sense (NULLs are never equal), so unlimited
--    unlinked rows coexist while one Discord account can back at most one
--    Ripple account — without that, two Ripple users could share a single
--    guild membership and both pass the auto-editing gate.
--
-- 2) "DiscordMemberProvision"
--    The idempotency ledger for channel creation. UNIQUE (guildId,
--    discordUserId) is the constraint that makes a rejoin / duplicate tick /
--    concurrent replica physically unable to mint a second channel pair.
--    "userId" is NULLABLE and ON DELETE SET NULL: the bot meets a Discord
--    member who may have no Ripple account, and deleting a Ripple account must
--    not erase the record of two channels that still exist in the real server.
--
-- Timestamp sorts after 20260802090000_lesson_video_transcoding.
-- DO NOT run against a database — deploy is out-of-band.

-- ─── 1. User identity link ──────────────────────────────────────────────────
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "discordUserId"   TEXT,
  ADD COLUMN IF NOT EXISTS "discordLinkedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "User_discordUserId_key" ON "User"("discordUserId");

-- ─── 2. Provisioned private-channel ledger ──────────────────────────────────
CREATE TABLE IF NOT EXISTS "DiscordMemberProvision" (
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

CREATE UNIQUE INDEX IF NOT EXISTS "DiscordMemberProvision_guildId_discordUserId_key"
  ON "DiscordMemberProvision"("guildId", "discordUserId");

CREATE INDEX IF NOT EXISTS "DiscordMemberProvision_userId_idx"
  ON "DiscordMemberProvision"("userId");

CREATE INDEX IF NOT EXISTS "DiscordMemberProvision_guildId_provisionedAt_idx"
  ON "DiscordMemberProvision"("guildId", "provisionedAt");

DO $$ BEGIN
  ALTER TABLE "DiscordMemberProvision"
    ADD CONSTRAINT "DiscordMemberProvision_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ─── 3. Row-Level Security for the NEW table ────────────────────────────────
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
