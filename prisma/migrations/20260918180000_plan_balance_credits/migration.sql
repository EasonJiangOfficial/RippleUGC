-- Plan leftover cache + per-entry split so unused PLAN credits can expire
-- at a cycle boundary without touching purchased packs.
-- Existing rows stay at planBalanceCredits = 0: already-promised rollover
-- is treated as purchased and is not clawed back.

ALTER TABLE "CreditAccount"
  ADD COLUMN "planBalanceCredits" DECIMAL(12,2) NOT NULL DEFAULT 0;

ALTER TABLE "CreditAccount"
  ADD CONSTRAINT "CreditAccount_planBalanceCredits_nonneg_chk"
  CHECK ("planBalanceCredits" >= 0);

ALTER TABLE "CreditAccount"
  ADD CONSTRAINT "CreditAccount_planBalance_le_balance_chk"
  CHECK ("planBalanceCredits" <= "balanceCredits");

ALTER TABLE "CreditLedgerEntry"
  ADD COLUMN "planAmountCredits" DECIMAL(12,2);
