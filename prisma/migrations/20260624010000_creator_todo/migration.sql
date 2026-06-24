-- CreatorTodo: a personal per-creator to-do the community leader assigns, with an
-- optional absolute startDate..dueDate range. The creator checks it off themselves.
CREATE TABLE "CreatorTodo" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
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
    CONSTRAINT "CreatorTodo_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CreatorTodo_brandId_creatorId_idx" ON "CreatorTodo"("brandId", "creatorId");
CREATE INDEX "CreatorTodo_creatorId_idx" ON "CreatorTodo"("creatorId");
CREATE INDEX "CreatorTodo_dueDate_idx" ON "CreatorTodo"("dueDate");

ALTER TABLE "CreatorTodo" ADD CONSTRAINT "CreatorTodo_brandId_fkey"
    FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CreatorTodo" ADD CONSTRAINT "CreatorTodo_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Defensive: a range's start can't be after its due (mirrors the roadmap day-window CHECK).
ALTER TABLE "CreatorTodo" ADD CONSTRAINT "CreatorTodo_date_window_valid"
    CHECK ("startDate" IS NULL OR "startDate" <= "dueDate");

-- Lock the table down to match the public-schema RLS pattern (20260609110000):
-- the schema-level USAGE revoke already blocks anon/authenticated, but enabling
-- per-table RLS + revoking grants is defence-in-depth for sensitive member task
-- data. The Prisma `postgres` owner bypasses RLS, so the app is unaffected.
ALTER TABLE "CreatorTodo" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "CreatorTodo" FROM anon, authenticated;
