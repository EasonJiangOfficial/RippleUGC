-- PayCycleViewSnapshot: an immutable, timestamped freeze of exactly what
-- views/owed were counted for a pay cycle at the moment the brand pressed
-- "Snapshot views now". Brands count views on pay day; creators often gain more
-- views afterward and dispute the amount — this row is the proof of what was
-- true when they were paid. `entries` is the frozen per-creator breakdown JSON
-- ([{ creatorId, name, videoCount, totalViews, totalPay }]) — a point-in-time
-- RECORD, read back verbatim for the dispute audit, never re-queried
-- relationally. See app/api/brand/pay-cycles/[id]/snapshot/route.ts.
CREATE TABLE "PayCycleViewSnapshot" (
    "id" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "capturedById" TEXT,
    "totalViews" INTEGER NOT NULL DEFAULT 0,
    "totalOwed" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "entries" JSONB NOT NULL DEFAULT '[]',
    CONSTRAINT "PayCycleViewSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PayCycleViewSnapshot_payCycleId_idx" ON "PayCycleViewSnapshot"("payCycleId");

ALTER TABLE "PayCycleViewSnapshot" ADD CONSTRAINT "PayCycleViewSnapshot_payCycleId_fkey"
    FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Lock the new table down to match the public-schema RLS pattern
-- (20260630000000_enable_rls_all_public_tables_v3): the schema-level USAGE
-- revoke already blocks anon/authenticated, but enabling per-table RLS +
-- revoking grants is defence-in-depth. The Prisma `postgres` owner bypasses
-- RLS, so the app is unaffected.
ALTER TABLE "PayCycleViewSnapshot" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "PayCycleViewSnapshot" FROM anon, authenticated;
