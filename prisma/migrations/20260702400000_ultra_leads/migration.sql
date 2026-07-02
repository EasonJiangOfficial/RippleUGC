-- Ultra application leads: captured from the "Apply for Ultra" modal so the
-- team can qualify + follow up. Qualification (revenue>5000, videos/day>=5,
-- >=1 deal/campaign) is stored at capture time.
CREATE TABLE "UltraLead" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "monthlyRevenue" INTEGER NOT NULL,
    "deals" INTEGER NOT NULL,
    "videosPerDay" INTEGER NOT NULL,
    "qualified" BOOLEAN NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UltraLead_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "UltraLead_createdAt_idx" ON "UltraLead"("createdAt");
CREATE INDEX "UltraLead_qualified_idx" ON "UltraLead"("qualified");
