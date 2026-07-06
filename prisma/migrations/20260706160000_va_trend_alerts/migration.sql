-- VA warmup / queue alerts for brand + community leaders.
CREATE TABLE "VaTrendAlert" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "vaId" TEXT NOT NULL,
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

    CONSTRAINT "VaTrendAlert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VaTrendAlert_brandId_vaId_alertType_period_key" ON "VaTrendAlert"("brandId", "vaId", "alertType", "period");
CREATE INDEX "VaTrendAlert_brandId_dismissedAt_readAt_idx" ON "VaTrendAlert"("brandId", "dismissedAt", "readAt");
CREATE INDEX "VaTrendAlert_brandId_lastTriggeredAt_idx" ON "VaTrendAlert"("brandId", "lastTriggeredAt" DESC);
CREATE INDEX "VaTrendAlert_vaId_idx" ON "VaTrendAlert"("vaId");

ALTER TABLE "VaTrendAlert" ADD CONSTRAINT "VaTrendAlert_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VaTrendAlert" ADD CONSTRAINT "VaTrendAlert_vaId_fkey" FOREIGN KEY ("vaId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
