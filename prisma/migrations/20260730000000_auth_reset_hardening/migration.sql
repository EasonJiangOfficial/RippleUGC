-- Password-reset hardening (#121). Two reported defects, three columns.
--
-- DEFECT 1 — completing a reset revoked nothing. Pre-existing sessions kept
-- working, which inverts the entire point of a reset ("my account is
-- compromised, I am resetting to kick the attacker out"). This app runs
-- `session: { strategy: "jwt" }` with NO NextAuth adapter, so a session is a
-- self-contained signed cookie: there are no session rows to delete, and the
-- vestigial "Session" table is referenced nowhere in the codebase. The only
-- possible fix is a server-side invalidation signal — `sessionsValidFrom` —
-- stamped at reset and compared in the `jwt` callback against the token's
-- `authAt` claim.
--
-- DEFECT 2 — the 6-digit reset code (randomInt(100000, 1000000): 900,000
-- values, ~19.8 bits) had no attempt cap, only a 5/min rate limit that delays
-- rather than stops. `passwordResetAttempts` counts FAILED submissions and
-- `passwordResetLockedUntil` records the lockout that destroys the code once
-- the cap is crossed.
--
-- Purely ADDITIVE and backfill-free:
--   * `passwordResetAttempts` is NOT NULL DEFAULT 0, so existing rows get 0
--     and start with a full budget.
--   * `passwordResetLockedUntil` and `sessionsValidFrom` are nullable with no
--     default. `sessionsValidFrom` being NULL for every existing row is what
--     makes this deploy log NOBODY out — a token is revoked only when a stamp
--     exists AND predates it.
--
-- ADD COLUMN IF NOT EXISTS is used (matching e.g.
-- 20260726100000_campaign_one_time_flat_rate) so a partially-applied replay is
-- re-runnable. Note this is the COLUMN form, which Postgres does support —
-- unlike ADD CONSTRAINT / CREATE TYPE, which have no IF NOT EXISTS and would
-- need a pg_constraint / pg_type-guarded DO block. No constraint or enum is
-- added here, so no such guard is required.
--
-- NO RLS BLOCK IS NEEDED. "User" predates the 20260717000000 baseline and
-- already has RLS enabled; adding columns to an RLS-enabled table inherits
-- that protection. This migration CREATEs no table, so the RLS new-table guard
-- and the apply-order guard both stay satisfied — it references only "User",
-- which every earlier migration already has.

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "passwordResetAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "passwordResetLockedUntil" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "sessionsValidFrom" TIMESTAMP(3);
