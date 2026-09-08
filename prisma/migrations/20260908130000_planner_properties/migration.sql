CREATE TABLE "PlannerConfiguration" (
  "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "config" JSONB NOT NULL
);
CREATE TABLE "PlannerRowValues" (
  "postId" TEXT PRIMARY KEY REFERENCES "ScheduledPost"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "PlannerConfiguration"("userId") ON DELETE CASCADE,
  "values" JSONB NOT NULL
);
CREATE INDEX "PlannerRowValues_userId_idx" ON "PlannerRowValues"("userId");
-- NextAuth identity is enforced by the server route; no direct Data API access.
ALTER TABLE "PlannerConfiguration" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlannerRowValues" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "PlannerConfiguration", "PlannerRowValues" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "PlannerConfiguration", "PlannerRowValues" FROM authenticated;
  END IF;
END $$;
