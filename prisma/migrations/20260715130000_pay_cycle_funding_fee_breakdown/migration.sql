-- Brand-borne Stripe Connect fee breakdown on PayCycleFunding (Interpretation A).
-- Creators are paid their FULL gross; the brand's cycle-close ACH debit covers every
-- per-creator Connect platform fee. These columns persist that breakdown so the debit
-- is auditable and re-close is idempotent.
--
-- ALL nullable + additive: existing/closed funding rows stay NULL and behave EXACTLY
-- as before (the OLD net-transfer allocator, total = Σ gross, no fee lines). A NULL
-- `achFeeCents` is the ERA DISCRIMINATOR — never back-fill old rows.
ALTER TABLE "PayCycleFunding" ADD COLUMN IF NOT EXISTS "creatorAmountCents" INTEGER;
ALTER TABLE "PayCycleFunding" ADD COLUMN IF NOT EXISTS "achFeeCents" INTEGER;
ALTER TABLE "PayCycleFunding" ADD COLUMN IF NOT EXISTS "payoutFeesCents" INTEGER;
ALTER TABLE "PayCycleFunding" ADD COLUMN IF NOT EXISTS "crossBorderFeesCents" INTEGER;
ALTER TABLE "PayCycleFunding" ADD COLUMN IF NOT EXISTS "fxEstimateCents" INTEGER;
