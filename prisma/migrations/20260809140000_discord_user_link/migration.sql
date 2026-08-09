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
-- WRITTEN, NOT APPLIED (no database is reachable from this worktree).

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "discordUserId" TEXT,
ADD COLUMN     "discordLinkedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "User_discordUserId_key" ON "User"("discordUserId");
