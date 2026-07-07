-- Leader-assigned weekly goals: optional brandId scopes goals to an org roster.
ALTER TABLE "WeeklyGoal" ADD COLUMN "brandId" TEXT;

CREATE INDEX "WeeklyGoal_brandId_creatorId_idx" ON "WeeklyGoal"("brandId", "creatorId");
CREATE INDEX "WeeklyGoal_brandId_creatorId_weekStartDate_idx" ON "WeeklyGoal"("brandId", "creatorId", "weekStartDate");

ALTER TABLE "WeeklyGoal" ADD CONSTRAINT "WeeklyGoal_brandId_fkey"
    FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
