-- Email outbox + delivery-status columns — post-mortem fixes #12 and #13.
--
-- See prisma/schema.prisma::EmailOutbox + User.emailDeliveryStatus for
-- column-by-column documentation.
--
-- Drift-safe with IF NOT EXISTS so a partial replay resumes cleanly.

BEGIN;

-- ─── EmailOutbox table ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "EmailOutbox" (
  "id"                TEXT NOT NULL,
  "messageKey"        TEXT NOT NULL,
  "to"                TEXT NOT NULL,
  "subject"           TEXT NOT NULL,
  "htmlBody"          TEXT NOT NULL,
  "status"            TEXT NOT NULL DEFAULT 'PENDING',
  "provider"          TEXT,
  "providerMessageId" TEXT,
  "attempts"          JSONB NOT NULL,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt"            TIMESTAMP(3),
  "failedAt"          TIMESTAMP(3),
  "lastError"         TEXT,
  CONSTRAINT "EmailOutbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EmailOutbox_messageKey_key"
  ON "EmailOutbox" ("messageKey");

CREATE INDEX IF NOT EXISTS "EmailOutbox_status_createdAt_idx"
  ON "EmailOutbox" ("status", "createdAt");

CREATE INDEX IF NOT EXISTS "EmailOutbox_to_idx"
  ON "EmailOutbox" ("to");

CREATE INDEX IF NOT EXISTS "EmailOutbox_providerMessageId_idx"
  ON "EmailOutbox" ("providerMessageId");

-- ─── User delivery-status columns ──────────────────────────────────────
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "emailDeliveryStatus" TEXT NOT NULL DEFAULT 'ok';

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "emailDeliveryUpdatedAt" TIMESTAMP(3);

COMMIT;
