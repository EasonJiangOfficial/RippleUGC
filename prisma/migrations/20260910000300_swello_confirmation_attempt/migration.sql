CREATE TABLE "SwelloConfirmationAttempt" (
  "id" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "originalVersion" INTEGER NOT NULL,
  "requestHash" TEXT NOT NULL,
  "warningEvidence" JSONB NOT NULL,
  "attemptToken" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'ATTEMPTING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "SwelloConfirmationAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SwelloConfirmationAttempt_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "SwelloOperation"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SwelloConfirmationAttempt_operationId_key" ON "SwelloConfirmationAttempt"("operationId");
CREATE UNIQUE INDEX "SwelloConfirmationAttempt_attemptToken_key" ON "SwelloConfirmationAttempt"("attemptToken");
CREATE UNIQUE INDEX "SwelloConfirmationAttempt_idempotencyKey_key" ON "SwelloConfirmationAttempt"("idempotencyKey");

-- Backend-only journal, matching SwelloOperation: no client policies. The
-- application uses the migration owner/bypassrls role; do not FORCE RLS.
ALTER TABLE "SwelloConfirmationAttempt" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "SwelloConfirmationAttempt" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "SwelloConfirmationAttempt" FROM authenticated;
  END IF;
END $$;
