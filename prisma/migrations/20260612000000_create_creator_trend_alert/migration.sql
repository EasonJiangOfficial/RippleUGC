-- feat(alerts): CreatorTrendAlert — additive, guarded, RLS-locked at birth
CREATE TABLE IF NOT EXISTS "CreatorTrendAlert" (
  "id" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "alertType" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'WARN',
  "title" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "context" JSONB,
  "period" TEXT NOT NULL DEFAULT '7d',
  "readAt" TIMESTAMP(3),
  "dismissedAt" TIMESTAMP(3),
  "cooldownUntil" TIMESTAMP(3) NOT NULL,
  "lastTriggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CreatorTrendAlert_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CreatorTrendAlert_brandId_fkey"   FOREIGN KEY ("brandId")   REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CreatorTrendAlert_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreatorTrendAlert_brandId_creatorId_alertType_period_key"
  ON "CreatorTrendAlert"("brandId", "creatorId", "alertType", "period");
CREATE INDEX IF NOT EXISTS "CreatorTrendAlert_brandId_dismissedAt_readAt_idx"
  ON "CreatorTrendAlert"("brandId", "dismissedAt", "readAt");
CREATE INDEX IF NOT EXISTS "CreatorTrendAlert_brandId_lastTriggeredAt_idx"
  ON "CreatorTrendAlert"("brandId", "lastTriggeredAt" DESC);
CREATE INDEX IF NOT EXISTS "CreatorTrendAlert_creatorId_idx"
  ON "CreatorTrendAlert"("creatorId");

-- RLS lockdown at creation (don't wait for the next catalog sweep — see
-- 20260609110000_enable_rls_all_public_tables for rationale):
ALTER TABLE "CreatorTrendAlert" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "CreatorTrendAlert" FROM anon, authenticated;
