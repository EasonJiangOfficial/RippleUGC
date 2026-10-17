-- K14: the Facebook cross-post refund owed by a receipt, kept on the operation
-- so a refund that fails (or a receipt adopted later by reconciliation) is
-- retried by the next receipt-reconciliation tick. NULL = no evidence, OWED =
-- the receipt showed the skip, SETTLED = the refund reached its answer.
-- Additive, nullable, no backfill, IF NOT EXISTS so a replay succeeds.

-- AlterTable
ALTER TABLE "SwelloOperation" ADD COLUMN IF NOT EXISTS "facebookSkip" TEXT;
