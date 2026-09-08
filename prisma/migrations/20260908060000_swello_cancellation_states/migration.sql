-- Keep the original schedule journal vocabulary. New cancellation states are
-- valid only for CANCEL; never let a schedule enter a cancellation proof state.
BEGIN;
ALTER TABLE "SwelloOperation" DROP CONSTRAINT "SwelloOperation_state_check";
ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_state_check" CHECK (
  "state" IN ('INTENT', 'ATTEMPTING', 'UNKNOWN', 'RECEIPT_PENDING', 'RECEIPT_CONFIRMED', 'REFUSED')
  OR (
    "action" = 'CANCEL'
    AND "state" IN ('CANCEL_ATTEMPTING', 'CANCEL_UNKNOWN', 'CANCEL_OBSERVED', 'CANCEL_CONFIRMED', 'CANCEL_LOCKED', 'CANCEL_UNCHANGED')
  )
);
COMMIT;
