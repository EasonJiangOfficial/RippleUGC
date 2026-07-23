-- Per-video view history (analytics: views-over-time graphs for brands and
-- creators). Additive-only: one new table, no changes to PlatformPost or any
-- other existing table. See lib/analytics/view-snapshots.ts for the write path
-- (append on sync, dedupe/heartbeat rule) and prisma/schema.prisma's
-- PostViewSnapshot docstring for the design rationale.

-- CreateTable
CREATE TABLE "PostViewSnapshot" (
    "id" TEXT NOT NULL,
    "platformPostId" TEXT NOT NULL,
    "views" INTEGER NOT NULL,
    "likes" INTEGER,
    "comments" INTEGER,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostViewSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PostViewSnapshot_platformPostId_capturedAt_idx" ON "PostViewSnapshot"("platformPostId", "capturedAt");

-- AddForeignKey
ALTER TABLE "PostViewSnapshot" ADD CONSTRAINT "PostViewSnapshot_platformPostId_fkey" FOREIGN KEY ("platformPostId") REFERENCES "PlatformPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-Level Security — a post-baseline CREATE TABLE must enable RLS in its
-- own migration (docs/SECURITY.md "New tables MUST get RLS"; the baseline's
-- catalog-driven pg_tables scan only covers tables that existed AT ITS apply
-- time). Role-safe: guards on role existence so this also replays cleanly on
-- a plain Postgres that lacks the Supabase anon/authenticated roles.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PostViewSnapshot');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'PostViewSnapshot');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'PostViewSnapshot');
  END IF;
END $$;
