-- PER-USER Discord identity link (owner, 2026-08-09: slash commands for
-- reminders + notes on creators).
--
-- THE PROBLEM THIS SOLVES: a Discord APPLICATION_COMMAND interaction carries a
-- Discord user snowflake and nothing else. Before this column,
-- app/api/webhooks/discord literally could not answer "which Ripple manager is
-- this, and which org are they acting for?" — and a reminder or a note about a
-- creator is org-scoped, private data, so guessing (from a username, a
-- nickname, or the channel the message was typed in) is not an option.
--
-- Purely ADDITIVE: two nullable columns on an EXISTING table. No new table, no
-- backfill, no default to write across every row. Every existing user starts
-- "not linked", which is exactly today's behaviour (they simply cannot use the
-- slash commands until they link).
--
-- NULLABLE + UNIQUE is the deliberate pairing. Postgres's unique index ignores
-- NULLs, so unlimited users can be "not linked" while no two users can ever
-- hold the SAME snowflake — which is what stops one Discord account from acting
-- as two Ripple identities. The callback turns the would-be P2002 into a
-- legible "already linked to another account" redirect rather than stealing the
-- link.
--
-- The index is created NON-concurrently on purpose: the column is brand new, so
-- every row's value is NULL and the build is effectively instantaneous. (The
-- repo's CONCURRENTLY convention exists for indexes over populated columns.)
--
-- NO CREATE TABLE here, so the post-baseline RLS guard
-- (prisma/__tests__/rls-new-table-guard.test.ts) does not apply: "User" is a
-- baseline table and already has row-level security enabled.
--
-- ⚠️ CORRECTED 2026-08-13: made idempotent (IF NOT EXISTS on both the ADD
-- COLUMN clauses and the index), matching the sibling migration
-- 20260803090000_discord_member_provisioning. That file ALSO adds
-- "User"."discordUserId"/"discordLinkedAt" (it sorts BEFORE this one, so it
-- applies first), which made this file's original unconditional ADD COLUMN
-- fail with 42701 "column already exists" on any empty-database replay —
-- caught by replaying all 96 migrations against a disposable Postgres. This
-- branch has never been pushed anywhere (`git ls-remote --heads origin` has
-- no ripple-v2-hyper-credits branch), so editing history here carries no
-- checksum-drift risk beyond developers' own local databases.

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "discordUserId" TEXT,
ADD COLUMN IF NOT EXISTS "discordLinkedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "User_discordUserId_key" ON "User"("discordUserId");
