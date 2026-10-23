-- A proven no-write warning is terminal, but is not REFUSED (which permits a
-- new revision). No automatic force, replacement, replay, or refund authority.
BEGIN;
ALTER TABLE "SwelloOperation" DROP CONSTRAINT "SwelloOperation_state_check";
ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_state_check" CHECK (
  "state" IN ('INTENT', 'ATTEMPTING', 'UNKNOWN', 'RECEIPT_PENDING', 'RECEIPT_CONFIRMED', 'REFUSED')
  OR ("action" = 'SCHEDULE' AND "state" = 'CONFIRMATION_REQUIRED')
  OR (
    "action" = 'CANCEL'
    AND "state" IN ('CANCEL_ATTEMPTING', 'CANCEL_UNKNOWN', 'CANCEL_OBSERVED', 'CANCEL_CONFIRMED', 'CANCEL_LOCKED', 'CANCEL_UNCHANGED')
  )
);
COMMIT;
