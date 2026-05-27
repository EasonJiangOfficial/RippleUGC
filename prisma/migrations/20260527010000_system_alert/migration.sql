-- System alert feed — adds SystemAlert table for the admin "System Health" tab.
--
-- See prisma/schema.prisma::SystemAlert for column-by-column documentation.
--
-- Drift-safe with IF NOT EXISTS so a partial replay (crashed migrate deploy
-- that already created the table) resumes cleanly. Indexes are also guarded.

BEGIN;

CREATE TABLE IF NOT EXISTS "SystemAlert" (
  "id"                 TEXT NOT NULL,
  "severity"           TEXT NOT NULL,
  "source"             TEXT NOT NULL,
  "code"               TEXT NOT NULL,
  "message"            TEXT NOT NULL,
  "context"            JSONB,
  "contextTruncated"   BOOLEAN NOT NULL DEFAULT false,
  "fingerprint"        TEXT NOT NULL,
  "occurrenceCount"    INTEGER NOT NULL DEFAULT 1,
  "firstSeenAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recentOccurrences"  JSONB,
  "resolvedAt"         TIMESTAMP(3),
  "resolvedBy"         TEXT,
  "reopenCount"        INTEGER NOT NULL DEFAULT 0,
  "entityType"         TEXT,
  "entityId"           TEXT,
  CONSTRAINT "SystemAlert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SystemAlert_fingerprint_key" ON "SystemAlert"("fingerprint");
CREATE INDEX IF NOT EXISTS "SystemAlert_severity_lastSeenAt_idx" ON "SystemAlert"("severity", "lastSeenAt" DESC);
CREATE INDEX IF NOT EXISTS "SystemAlert_resolvedAt_severity_idx" ON "SystemAlert"("resolvedAt", "severity");
CREATE INDEX IF NOT EXISTS "SystemAlert_entityType_entityId_idx" ON "SystemAlert"("entityType", "entityId");
CREATE INDEX IF NOT EXISTS "SystemAlert_source_code_idx" ON "SystemAlert"("source", "code");

COMMIT;
