-- Add FACEBOOK to the Platform enum (creator-side Facebook posting via
-- Post-for-Me). Additive and backfill-free.
--
-- NOTE: `ALTER TYPE ... ADD VALUE` cannot run inside a transaction block
-- alongside other DDL on older Postgres versions — this migration is
-- deliberately standalone (one statement, nothing else), matching the
-- prior enum-extending migrations (add_reviewer_role, add_max_plan, etc).
ALTER TYPE "Platform" ADD VALUE IF NOT EXISTS 'FACEBOOK';
