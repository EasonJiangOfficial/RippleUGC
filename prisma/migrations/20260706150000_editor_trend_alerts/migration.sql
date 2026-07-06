-- NOTE: 20260706121000_creative_phase_error_backfill already applied on prod; do not edit that migration.
-- Editor throughput / queue alerts for brand + community leaders.
CREATE TABLE "EditorTrendAlert" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "editorId" TEXT NOT NULL,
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

    CONSTRAINT "EditorTrendAlert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EditorTrendAlert_brandId_editorId_alertType_period_key" ON "EditorTrendAlert"("brandId", "editorId", "alertType", "period");
CREATE INDEX "EditorTrendAlert_brandId_dismissedAt_readAt_idx" ON "EditorTrendAlert"("brandId", "dismissedAt", "readAt");
CREATE INDEX "EditorTrendAlert_brandId_lastTriggeredAt_idx" ON "EditorTrendAlert"("brandId", "lastTriggeredAt" DESC);
CREATE INDEX "EditorTrendAlert_editorId_idx" ON "EditorTrendAlert"("editorId");

ALTER TABLE "EditorTrendAlert" ADD CONSTRAINT "EditorTrendAlert_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditorTrendAlert" ADD CONSTRAINT "EditorTrendAlert_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
