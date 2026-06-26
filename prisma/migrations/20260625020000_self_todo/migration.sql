-- SelfTodo: a creator's OWN personal to-do (they create + check it off). Kept
-- separate from CreatorTodo (leader-assigned, with a manager reminder fan-out):
-- a self-todo has no community/leader and never emails anyone but its creator.
CREATE TABLE "SelfTodo" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "startDate" TIMESTAMP(3),
    "dueDate" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "dueReminderSentAt" TIMESTAMP(3),
    "overdueSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SelfTodo_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SelfTodo_creatorId_idx" ON "SelfTodo"("creatorId");
CREATE INDEX "SelfTodo_dueDate_idx" ON "SelfTodo"("dueDate");

ALTER TABLE "SelfTodo" ADD CONSTRAINT "SelfTodo_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Defensive: a range's start can't be after its due (mirrors CreatorTodo).
ALTER TABLE "SelfTodo" ADD CONSTRAINT "SelfTodo_date_window_valid"
    CHECK ("startDate" IS NULL OR "startDate" <= "dueDate");

-- Lock the table down to match the public-schema RLS pattern (20260609110000):
-- the schema-level USAGE revoke already blocks anon/authenticated, but enabling
-- per-table RLS + revoking grants is defence-in-depth for personal task data.
-- The Prisma `postgres` owner bypasses RLS, so the app is unaffected.
ALTER TABLE "SelfTodo" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "SelfTodo" FROM anon, authenticated;
