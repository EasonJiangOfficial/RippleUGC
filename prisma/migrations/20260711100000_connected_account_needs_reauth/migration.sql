-- Reconnect surfacing for hard PFM provider-credential failures (health-sweep
-- task #40: real publish failures were invisible to users).
--
-- Adds ConnectedAccount.needsReauthAt: null (default) means the account's
-- publish credential is presumed healthy. Set to the wall-clock instant the
-- worker's publish path FIRST classifies a HARD provider-credential failure
-- for this account (TikTok "refresh token invalid/expired", Meta
-- session-invalidated/permission-revoked shapes — see
-- lib/posts/session-invalidated.ts). This is distinct from tokenExpiresAt
-- because POST_FOR_ME accounts have no meaningful token-expiry timestamp of
-- our own (PFM manages refresh internally) yet can still hard-fail when the
-- underlying provider refresh token dies or a permission is revoked. Cleared
-- back to null when a publish to that account next succeeds, or when the
-- account reconciles through a completed re-auth
-- (lib/providers/pfm-reconcile.ts upsert).
--
-- ADDITIVE-ONLY: a new NULLABLE column, no DEFAULT, no backfill. Existing
-- rows read null (== healthy, matches today's implicit assumption) until the
-- next publish attempt or reconcile touches them. NO destructive change, NO
-- DROP, NO RENAME, NO data precondition — no pre-deploy scan required.
-- Drift-safe (IF NOT EXISTS) — roll-forward only.

ALTER TABLE "ConnectedAccount"
  ADD COLUMN IF NOT EXISTS "needsReauthAt" TIMESTAMP(3);
