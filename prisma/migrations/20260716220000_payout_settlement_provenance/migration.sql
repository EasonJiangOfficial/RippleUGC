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

-- ── R (fix-round R): TEMPORARY cutover shim — drop in the first post-cutover migration ──
-- The one-shot UPDATE above is a SNAPSHOT taken at migrate-deploy time. It is snapshot-correct
-- but NOT deployment-safe on its own: Vercel runs `prisma migrate deploy` at BUILD time and the
-- Railway worker fleet cuts over to the new close-tx stamp INDEPENDENTLY, so there is a window in
-- which the migration has committed (backfill done) but OLD code is still closing cycles. An
-- OLD-code close committing AFTER the backfill snapshot but BEFORE full cutover writes its Wise
-- Payment rows with "wiseEligibleAtClose" = false (the column default) and is NEVER revisited —
-- the batch resolve, the F-P5 un-stamp, the Wise-batch retry endpoint AND the strand observer all
-- gate on the flag, so those creators are silently skipped and the strand observer is blind to
-- them. This trigger closes that window: on any PayCycle transition INTO CLOSED it stamps the flag
-- on that cycle's Wise Payment rows using the EXACT predicate of the backfill above
-- ("provider" = 'WISE' AND "status" IN ('PENDING','APPROVED')), so an old-code close during the
-- window is stamped IDENTICALLY to what the snapshot would have caught. It fires at the
-- close-INSTANT (WHEN OLD.status <> CLOSED AND NEW.status = CLOSED), where "provider" still
-- reflects the close-time stamp — NOT a generic post-close provider fallback (provider is mutable
-- post-close and spoofable; this never reads it after close). It is idempotent with the NEW close
-- path: the new code stamps the frozen eligible set to true INSIDE the same close tx BEFORE the
-- PayCycle status UPDATE, so those rows already carry true and the trigger's
-- "wiseEligibleAtClose" = false guard skips them — a new-code close is a trigger no-op, an
-- old-code close is stamped. The trigger writes Payment (never PayCycle), so it cannot recurse.
CREATE OR REPLACE FUNCTION tmp_wise_eligibility_cutover_fn()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE "Payment"
     SET "wiseEligibleAtClose" = true
   WHERE "payCycleId" = NEW."id"
     AND "provider" = 'WISE'
     AND "status" IN ('PENDING', 'APPROVED')
     AND "wiseEligibleAtClose" = false;
  RETURN NULL; -- AFTER trigger: return value is ignored
END;
$$;

DROP TRIGGER IF EXISTS tmp_wise_eligibility_cutover ON "PayCycle";
CREATE TRIGGER tmp_wise_eligibility_cutover
  AFTER UPDATE ON "PayCycle"
  FOR EACH ROW
  WHEN (OLD."status" IS DISTINCT FROM 'CLOSED' AND NEW."status" = 'CLOSED')
  EXECUTE FUNCTION tmp_wise_eligibility_cutover_fn();
