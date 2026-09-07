-- CreateTable
CREATE TABLE "SwelloOperation" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "accountMappingId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "requestHash" TEXT NOT NULL,
    "requestBody" JSONB NOT NULL,
    "clientReference" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "remoteAccountId" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'INTENT',
    "firstAttemptAt" TIMESTAMP(3),
    "attemptToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "remoteContentId" INTEGER,
    "remotePostId" TEXT,
    "receiptObservedAt" TIMESTAMP(3),
    "receiptConfirmedAt" TIMESTAMP(3),
    "refusalCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SwelloOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SwelloOperation_clientReference_key" ON "SwelloOperation"("clientReference");

-- CreateIndex
CREATE UNIQUE INDEX "SwelloOperation_idempotencyKey_key" ON "SwelloOperation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SwelloOperation_state_leaseExpiresAt_idx" ON "SwelloOperation"("state", "leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SwelloOperation_scheduledPostId_accountMappingId_action_rev_key" ON "SwelloOperation"("scheduledPostId", "accountMappingId", "action", "revision");

-- AddForeignKey
ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_accountMappingId_fkey" FOREIGN KEY ("accountMappingId") REFERENCES "SwelloAccountMapping"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_action_check" CHECK ("action" IN ('SCHEDULE', 'PATCH', 'CANCEL'));
ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_state_check" CHECK ("state" IN ('INTENT', 'ATTEMPTING', 'UNKNOWN', 'RECEIPT_PENDING', 'RECEIPT_CONFIRMED', 'REFUSED'));
ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_revision_check" CHECK ("revision" > 0 AND "remoteAccountId" > 0 AND "version" >= 0);

-- Server-only partner identities and request data (docs/SECURITY.md).
-- No policies: access stays with the application owner/bypassrls role.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['SwelloOperation'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
