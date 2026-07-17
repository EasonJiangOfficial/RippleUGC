-- Fix-round P (payout settlement state machine): per-payout provenance for a
-- MONOTONIC, direction-aware settlement, plus an IMMUTABLE close-time Wise
-- eligibility flag. Every column here is ADDITIVE + nullable/defaulted with a
-- NO back-fill semantics, so every existing row keeps its current behaviour and
-- no RLS change is needed (a new column inherits the table's existing row
-- policies, mirroring the PayCyclePayoutRoute / BrandPayoutMethod additive
-- migrations). NO new enum values are added, so nothing here uses a value the
-- same transaction created.
--
-- ── PayoutTransfer: per-payout settlement provenance (F-P1) ─────────────────
-- A connected-account payout can go paid → failed (bank bounce) and the two
-- events can arrive in either order or be redelivered. The pre-P settlement used
-- `payoutStatus != incoming` as its only guard, which is DIRECTION-BLIND: a stale
-- PAID could overwrite a FAILED and a later FAILED updated only the transfer,
-- leaving the sentinel Payment CONFIRMED. To serialize transitions per payout we
-- persist:
--   stripePayoutId          — the Stripe payout object id that produced the
--                             CURRENT terminal payoutStatus (persisted at first
--                             correlation). Distinguishes "same payout" (FAILED
--                             dominates a stale PAID) from a "newer payout" (which
--                             MAY settle a previously-failed transfer).
--   eventCreated            — that payout's Stripe `created` (unix seconds), the
--                             cross-payout freshness key: a strictly-newer payout
--                             wins, an older/stale snapshot cannot regress state.
--   payoutStatusUpdatedAt   — server clock of the last terminal write (audit /
--                             tie-break; NOT the ordering authority — eventCreated
--                             is, because it is Stripe's own emit order).
ALTER TABLE "PayoutTransfer"
  ADD COLUMN IF NOT EXISTS "stripePayoutId" TEXT,
  ADD COLUMN IF NOT EXISTS "eventCreated" INTEGER,
  ADD COLUMN IF NOT EXISTS "payoutStatusUpdatedAt" TIMESTAMP(3);

-- Correlate settlement writes back to a payout id (the batch-settlement guards
-- filter on stripePayoutId), and let recovery/audit find a transfer by its payout.
CREATE INDEX IF NOT EXISTS "PayoutTransfer_stripePayoutId_idx"
  ON "PayoutTransfer" ("stripePayoutId");

-- ── Payment: immutable close-time Wise eligibility (F-P5) ───────────────────
-- `provider = WISE` is MUTABLE lane state: a post-close manual Wise attempt stamps
-- provider=WISE, and a FAILED→PENDING recovery PATCH keeps it — so gating the
-- automatic batch on provider let a row that was NOT eligible at close be swept
-- into a batch retry. This flag is stamped ONCE inside the close transaction, on
-- exactly the creators Wise-eligible at close, and is NEVER mutated by any lane
-- change (manual send, PATCH, un-stamp). The batch + retry filter on IT, so a row
-- not eligible at close can never enter the automatic batch regardless of later
-- provider/status changes. Defaults false: every existing/legacy row is
-- close-ineligible (fail-closed), matching the pre-P "never auto-batched" reality
-- for rows the frozen set did not include.
ALTER TABLE "Payment"
  ADD COLUMN IF NOT EXISTS "wiseEligibleAtClose" BOOLEAN NOT NULL DEFAULT false;
