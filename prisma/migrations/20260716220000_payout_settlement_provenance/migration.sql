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

-- ── Q4 (fix-round Q): backfill wiseEligibleAtClose for pre-migration CLOSED cycles ──
-- The flag is stamped in the close transaction going forward, but every cycle CLOSED
-- BEFORE this migration has it defaulted false — so the batch resolve, the F-P5
-- un-stamp, the Wise-batch retry endpoint, and the strand observer (all of which now
-- gate on wiseEligibleAtClose) would silently SKIP every legacy Wise creator.
--
-- Backfill it to TRUE for exactly the rows the OLD provider-based logic treated as the
-- close-time eligible set. Provenance: the pre-P-full `resolveEligiblePayouts`
-- (lib/payout/wise-batch.ts @ commit 9c4a8b8d) selected the batch's rows with
-- `provider = WISE  AND  status IN (PENDING, APPROVED)` (the runtime method/wiseEmail
-- re-checks only SHRINK that set and are STILL applied at batch time by current code,
-- so they are not part of close-time membership). Mirrored here in SQL, scoped to
-- cycles already CLOSED. Deliberately NO `payoutRoute` filter: the old provider-based
-- logic used provider=WISE as the discriminator precisely because a legacy cycle closed
-- before `payoutRoute` existed is NULL, and those NULL-route legacy cycles must be
-- covered too (matching legacy behaviour) — `provider = WISE` is the stable close-time
-- stamp. This PRESERVES legacy behaviour for legacy rows; new closes use the frozen
-- close-tx stamp. `provider` is a nullable text column (PAYPAL | WISE | MANUAL); status
-- is the PaymentStatus enum; PayCycle.status is the PayCycleStatus enum.
--
-- Idempotent (`wiseEligibleAtClose = false` guard). A cycle closing in the deploy-instant
-- window between the ADD COLUMN and this UPDATE could receive BOTH the new frozen stamp
-- and this superset backfill; the window is negligible and both write the same TRUE.
UPDATE "Payment" AS p
SET "wiseEligibleAtClose" = true
FROM "PayCycle" AS c
WHERE p."payCycleId" = c."id"
  AND c."status" = 'CLOSED'
  AND p."provider" = 'WISE'
  AND p."status" IN ('PENDING', 'APPROVED')
  AND p."wiseEligibleAtClose" = false;
