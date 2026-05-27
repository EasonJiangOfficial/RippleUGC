-- Stripe event idempotency log (post-mortem #11) — adds StripeEvent table so
-- the webhook can de-dupe redeliveries (Stripe retries failed deliveries for
-- up to 3 days with exponential backoff). Without this table, a flaky handler
-- could re-execute the same `invoice.paid` and double-apply state, and a
-- handler that fixed itself between retries would still re-run successful
-- side effects on the next delivery.
--
-- See prisma/schema.prisma::StripeEvent for column-by-column documentation.
--
-- Drift-safe with IF NOT EXISTS so a partial replay (crashed migrate deploy
-- that already created the table) resumes cleanly. Indexes are also guarded.

BEGIN;

CREATE TABLE IF NOT EXISTS "StripeEvent" (
  "id"             TEXT NOT NULL,
  "stripeEventId"  TEXT NOT NULL,
  "type"           TEXT NOT NULL,
  "receivedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt"    TIMESTAMP(3),
  "succeeded"      BOOLEAN NOT NULL DEFAULT false,
  "attemptCount"   INTEGER NOT NULL DEFAULT 0,
  "lastError"      TEXT,
  CONSTRAINT "StripeEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "StripeEvent_stripeEventId_key" ON "StripeEvent"("stripeEventId");
CREATE INDEX IF NOT EXISTS "StripeEvent_type_receivedAt_idx" ON "StripeEvent"("type", "receivedAt" DESC);
CREATE INDEX IF NOT EXISTS "StripeEvent_processedAt_idx" ON "StripeEvent"("processedAt");

COMMIT;
