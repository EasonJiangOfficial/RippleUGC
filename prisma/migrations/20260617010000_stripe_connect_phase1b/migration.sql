-- Stripe Connect Phase 1b: creator Express payout accounts, brand ACH funding
-- source placeholders, pay-cycle funding/transfer state, and a Connect webhook
-- event ledger. Additive only; no live funding or transfer actions are wired in
-- this migration.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ConnectedPayoutAccountStatus') THEN
    CREATE TYPE "ConnectedPayoutAccountStatus" AS ENUM ('NOT_STARTED', 'PENDING', 'RESTRICTED', 'READY', 'DISABLED');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'BrandFundingSourceStatus') THEN
    CREATE TYPE "BrandFundingSourceStatus" AS ENUM ('PENDING', 'VERIFYING', 'ACTIVE', 'FAILED', 'DISABLED');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayCycleFundingStatus') THEN
    CREATE TYPE "PayCycleFundingStatus" AS ENUM ('PENDING', 'PAYMENT_PROCESSING', 'PAYMENT_SUCCEEDED', 'FUNDS_AVAILABLE', 'FAILED', 'DISPUTED', 'REFUNDED');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayoutTransferStatus') THEN
    CREATE TYPE "PayoutTransferStatus" AS ENUM ('PENDING', 'TRANSFERRED', 'FAILED', 'REVERSED');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayoutBankStatus') THEN
    CREATE TYPE "PayoutBankStatus" AS ENUM ('UNKNOWN', 'IN_TRANSIT', 'PAID', 'FAILED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "ConnectedPayoutAccount" (
  "id"                       TEXT NOT NULL,
  "userId"                   TEXT NOT NULL,
  "stripeAccountId"          TEXT NOT NULL,
  "country"                  TEXT NOT NULL DEFAULT 'US',
  "payoutsEnabled"           BOOLEAN NOT NULL DEFAULT false,
  "transfersActive"          BOOLEAN NOT NULL DEFAULT false,
  "detailsSubmitted"         BOOLEAN NOT NULL DEFAULT false,
  "disabledReason"           TEXT,
  "requirementsCurrentlyDue" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "requirementsPastDue"      TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "externalAccountLast4"     TEXT,
  "payoutScheduleJson"       JSONB,
  "status"                   "ConnectedPayoutAccountStatus" NOT NULL DEFAULT 'NOT_STARTED',
  "lastSyncedEventAt"        TIMESTAMP(3),
  "createdAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectedPayoutAccount_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectedPayoutAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "BrandFundingSource" (
  "id"                    TEXT NOT NULL,
  "brandId"               TEXT NOT NULL,
  "stripeCustomerId"      TEXT NOT NULL,
  "stripePaymentMethodId" TEXT,
  "bankLast4"             TEXT,
  "accountHolderType"     TEXT,
  "stripeMandateId"       TEXT,
  "mandateVersion"        TEXT,
  "mandateAcceptedAt"     TIMESTAMP(3),
  "mandateAcceptedIp"     TEXT,
  "status"                "BrandFundingSourceStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BrandFundingSource_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BrandFundingSource_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "PayCycleFunding" (
  "id"                    TEXT NOT NULL,
  "payCycleId"            TEXT NOT NULL,
  "brandId"               TEXT NOT NULL,
  "totalAmountCents"      INTEGER NOT NULL,
  "stripePaymentIntentId" TEXT,
  "idempotencyKey"        TEXT NOT NULL,
  "status"                "PayCycleFundingStatus" NOT NULL DEFAULT 'PENDING',
  "availableAt"           TIMESTAMP(3),
  "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PayCycleFunding_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PayCycleFunding_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PayCycleFunding_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "PayoutTransfer" (
  "id"                 TEXT NOT NULL,
  "payCycleFundingId" TEXT NOT NULL,
  "payCycleId"         TEXT NOT NULL,
  "userId"             TEXT NOT NULL,
  "amountCents"        INTEGER NOT NULL,
  "idempotencyKey"     TEXT NOT NULL,
  "stripeTransferId"   TEXT,
  "transferStatus"     "PayoutTransferStatus" NOT NULL DEFAULT 'PENDING',
  "payoutStatus"       "PayoutBankStatus" NOT NULL DEFAULT 'UNKNOWN',
  "failureReason"      TEXT,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"          TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PayoutTransfer_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PayoutTransfer_payCycleFundingId_fkey" FOREIGN KEY ("payCycleFundingId") REFERENCES "PayCycleFunding"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PayoutTransfer_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PayoutTransfer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "StripeEventLedger" (
  "id"            TEXT NOT NULL,
  "stripeEventId" TEXT NOT NULL,
  "type"          TEXT NOT NULL,
  "processedAt"   TIMESTAMP(3),
  "payloadJson"   JSONB NOT NULL,
  CONSTRAINT "StripeEventLedger_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ConnectedPayoutAccount_userId_key" ON "ConnectedPayoutAccount"("userId");
CREATE UNIQUE INDEX IF NOT EXISTS "ConnectedPayoutAccount_stripeAccountId_key" ON "ConnectedPayoutAccount"("stripeAccountId");
CREATE INDEX IF NOT EXISTS "ConnectedPayoutAccount_status_idx" ON "ConnectedPayoutAccount"("status");
CREATE INDEX IF NOT EXISTS "ConnectedPayoutAccount_lastSyncedEventAt_idx" ON "ConnectedPayoutAccount"("lastSyncedEventAt");

CREATE UNIQUE INDEX IF NOT EXISTS "BrandFundingSource_brandId_key" ON "BrandFundingSource"("brandId");
CREATE UNIQUE INDEX IF NOT EXISTS "BrandFundingSource_stripeCustomerId_key" ON "BrandFundingSource"("stripeCustomerId");
CREATE UNIQUE INDEX IF NOT EXISTS "BrandFundingSource_stripePaymentMethodId_key" ON "BrandFundingSource"("stripePaymentMethodId");
CREATE INDEX IF NOT EXISTS "BrandFundingSource_status_idx" ON "BrandFundingSource"("status");

CREATE UNIQUE INDEX IF NOT EXISTS "PayCycleFunding_payCycleId_key" ON "PayCycleFunding"("payCycleId");
CREATE UNIQUE INDEX IF NOT EXISTS "PayCycleFunding_stripePaymentIntentId_key" ON "PayCycleFunding"("stripePaymentIntentId");
CREATE UNIQUE INDEX IF NOT EXISTS "PayCycleFunding_idempotencyKey_key" ON "PayCycleFunding"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "PayCycleFunding_brandId_idx" ON "PayCycleFunding"("brandId");
CREATE INDEX IF NOT EXISTS "PayCycleFunding_status_idx" ON "PayCycleFunding"("status");
CREATE INDEX IF NOT EXISTS "PayCycleFunding_availableAt_idx" ON "PayCycleFunding"("availableAt");

CREATE UNIQUE INDEX IF NOT EXISTS "PayoutTransfer_idempotencyKey_key" ON "PayoutTransfer"("idempotencyKey");
CREATE UNIQUE INDEX IF NOT EXISTS "PayoutTransfer_stripeTransferId_key" ON "PayoutTransfer"("stripeTransferId");
CREATE UNIQUE INDEX IF NOT EXISTS "PayoutTransfer_payCycleId_userId_key" ON "PayoutTransfer"("payCycleId", "userId");
CREATE INDEX IF NOT EXISTS "PayoutTransfer_payCycleFundingId_idx" ON "PayoutTransfer"("payCycleFundingId");
CREATE INDEX IF NOT EXISTS "PayoutTransfer_userId_idx" ON "PayoutTransfer"("userId");
CREATE INDEX IF NOT EXISTS "PayoutTransfer_transferStatus_idx" ON "PayoutTransfer"("transferStatus");
CREATE INDEX IF NOT EXISTS "PayoutTransfer_payoutStatus_idx" ON "PayoutTransfer"("payoutStatus");

CREATE UNIQUE INDEX IF NOT EXISTS "StripeEventLedger_stripeEventId_key" ON "StripeEventLedger"("stripeEventId");
CREATE INDEX IF NOT EXISTS "StripeEventLedger_type_processedAt_idx" ON "StripeEventLedger"("type", "processedAt");
CREATE INDEX IF NOT EXISTS "StripeEventLedger_processedAt_idx" ON "StripeEventLedger"("processedAt");

COMMIT;
