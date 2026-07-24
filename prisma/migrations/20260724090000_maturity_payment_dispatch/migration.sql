-- Maturity payments dispatch: the payout rail for PayCycleMaturityPayment rows.
-- Purely ADDITIVE — one new nullable column + one new table, no rewrite of any
-- existing row and no enum change (the 3 MATURITY_* EscrowEntryType values already
-- landed in 20260723100000_pay_maturity_ledger_entry_types). Timestamp sorts after
-- 20260723100000. DO NOT run against a DB — deploy is out-of-band.

-- PayCycleMaturityPayment.recipientFingerprint: HMAC of the payout destination,
-- bound at the first dispatch attempt and verified on retry — mirrors
-- Payment.recipientFingerprint. NULL for every existing row (fail-open: no bound
-- fingerprint yet, so the first dispatch freezes it).
ALTER TABLE "PayCycleMaturityPayment" ADD COLUMN "recipientFingerprint" TEXT;

-- PayCycleMaturityPaymentTransaction: exact structural mirror of
-- PaymentTransaction, keyed on maturityPaymentId. Provider request/response +
-- environment/recipient binding audit for a maturity payout, kept in its own
-- table so the hardened Payment audit table is never widened to a second parent.
CREATE TABLE "PayCycleMaturityPaymentTransaction" (
    "id" TEXT NOT NULL,
    "maturityPaymentId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerPayoutId" TEXT,
    "providerStatus" TEXT,
    "requestPayload" JSONB,
    "responsePayload" JSONB,
    "webhookEvents" JSONB NOT NULL DEFAULT '[]',
    "providerEnvironment" "ProviderEnvironment",
    "recipientFingerprint" TEXT,
    "payoutInfoVersion" INTEGER,
    "currency" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayCycleMaturityPaymentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayCycleMaturityPaymentTransaction_maturityPaymentId_key" ON "PayCycleMaturityPaymentTransaction"("maturityPaymentId");

-- CreateIndex
CREATE INDEX "PayCycleMaturityPaymentTransaction_provider_providerPayoutId_idx" ON "PayCycleMaturityPaymentTransaction"("provider", "providerPayoutId");

-- AddForeignKey
ALTER TABLE "PayCycleMaturityPaymentTransaction" ADD CONSTRAINT "PayCycleMaturityPaymentTransaction_maturityPaymentId_fkey" FOREIGN KEY ("maturityPaymentId") REFERENCES "PayCycleMaturityPayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-Level Security: enable RLS on the new table, role-safe (mirrors
-- 20260723090000_pay_maturity_window's idiom — REVOKE guarded on role existence
-- so this also replays on a plain Postgres lacking the Supabase anon/authenticated
-- roles).
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PayCycleMaturityPaymentTransaction');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'PayCycleMaturityPaymentTransaction'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'PayCycleMaturityPaymentTransaction'); END IF;
END $$;
