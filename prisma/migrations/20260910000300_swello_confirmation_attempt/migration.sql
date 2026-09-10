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
