-- Additive, audited analytics identity links. No existing account data changes.
CREATE TABLE "AnalyticsAccountLink" (
    "id" TEXT NOT NULL,
    "targetAccountId" TEXT NOT NULL,
    "metricPlatform" "Platform" NOT NULL,
    "sourceAccountId" TEXT NOT NULL,
    "verifiedByUserId" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AnalyticsAccountLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AnalyticsAccountLink_targetAccountId_metricPlatform_key" ON "AnalyticsAccountLink"("targetAccountId", "metricPlatform");
CREATE INDEX "AnalyticsAccountLink_sourceAccountId_idx" ON "AnalyticsAccountLink"("sourceAccountId");
CREATE INDEX "AnalyticsAccountLink_verifiedByUserId_idx" ON "AnalyticsAccountLink"("verifiedByUserId");
CREATE INDEX "AnalyticsAccountLink_revokedByUserId_idx" ON "AnalyticsAccountLink"("revokedByUserId");
ALTER TABLE "AnalyticsAccountLink" ADD CONSTRAINT "AnalyticsAccountLink_targetAccountId_fkey" FOREIGN KEY ("targetAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AnalyticsAccountLink" ADD CONSTRAINT "AnalyticsAccountLink_sourceAccountId_fkey" FOREIGN KEY ("sourceAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AnalyticsAccountLink" ADD CONSTRAINT "AnalyticsAccountLink_verifiedByUserId_fkey" FOREIGN KEY ("verifiedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AnalyticsAccountLink" ADD CONSTRAINT "AnalyticsAccountLink_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- public is exposed through Supabase's Data API. This backend-only audit table
-- intentionally has no anon/authenticated policies; Prisma's service role owns
-- access and RLS denies client roles by default.
ALTER TABLE "public"."AnalyticsAccountLink" ENABLE ROW LEVEL SECURITY;
