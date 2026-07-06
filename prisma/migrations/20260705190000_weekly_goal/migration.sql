CREATE TABLE "WeeklyGoal" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "weekStartDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "dueReminderSentAt" TIMESTAMP(3),
    "overdueSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WeeklyGoal_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "WeeklyGoal_creatorId_idx" ON "WeeklyGoal"("creatorId");
CREATE INDEX "WeeklyGoal_creatorId_weekStartDate_idx" ON "WeeklyGoal"("creatorId", "weekStartDate");
CREATE INDEX "WeeklyGoal_dueDate_idx" ON "WeeklyGoal"("dueDate");
ALTER TABLE "WeeklyGoal" ADD CONSTRAINT "WeeklyGoal_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WeeklyGoal" ADD CONSTRAINT "WeeklyGoal_week_window_valid"
    CHECK ("weekStartDate" <= "dueDate");
ALTER TABLE "WeeklyGoal" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "WeeklyGoal" FROM anon, authenticated;
