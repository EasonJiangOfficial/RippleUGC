-- Per-user opt-out toggles for the post-publish email pipeline.
--
-- Why
-- ───
-- The worker fires a success email when every target lands PUBLISHED, and a
-- failure email when the post lands FAILED or PARTIALLY_PUBLISHED. Users that
-- post on a heavy schedule may want to silence one or both streams without
-- giving up the other or the in-app notifications. Two booleans on User —
-- one per channel — keep the gating server-side and trivial to reason about
-- at send time.
--
-- Default ON
-- ──────────
-- Existing users already receive the failure email today, so flipping
-- `emailOnPostFailure` to ON by default is a no-op behaviour change. The
-- success email is new but the default also stays ON: opt-in by default
-- matches every other email this app sends (verify, password reset, token
-- expiry, trial, payment failed). Users that don't want it disable it from
-- Settings.
--
-- Drift-safe
-- ──────────
-- Wrapped in a transaction with IF NOT EXISTS so a partial replay (e.g., a
-- crashed migrate deploy that already added one column) cleanly resumes
-- instead of erroring out. Lands AFTER 20260527010000_system_alert when
-- both feature branches ship in order.

BEGIN;

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "emailOnPostSuccess" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "emailOnPostFailure" BOOLEAN NOT NULL DEFAULT true;

COMMIT;
