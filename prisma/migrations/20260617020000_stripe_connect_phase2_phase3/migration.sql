-- Stripe Connect Phase 2/3: represent creator obligations that are recorded
-- at pay-cycle close but cannot be transferred yet (missing READY account or
-- below the payout threshold). Additive enum value only.

ALTER TYPE "PayoutTransferStatus" ADD VALUE IF NOT EXISTS 'INELIGIBLE';
ALTER TYPE "PayoutTransferStatus" ADD VALUE IF NOT EXISTS 'PROCESSING';
