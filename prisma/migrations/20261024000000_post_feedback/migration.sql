-- CreateTable
CREATE TABLE "PostFeedback" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "platformPostId" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "discordStatus" TEXT,
    "discordMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PostFeedback_platformPostId_createdAt_idx" ON "PostFeedback"("platformPostId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PostFeedback_authorUserId_clientKey_key" ON "PostFeedback"("authorUserId", "clientKey");

-- AddForeignKey
ALTER TABLE "PostFeedback" ADD CONSTRAINT "PostFeedback_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostFeedback" ADD CONSTRAINT "PostFeedback_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostFeedback" ADD CONSTRAINT "PostFeedback_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostFeedback" ADD CONSTRAINT "PostFeedback_platformPostId_fkey" FOREIGN KEY ("platformPostId") REFERENCES "PlatformPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ROW LEVEL SECURITY (REQUIRED, docs/SECURITY.md): same role-guarded idiom as
-- 20261006000000_creator_expenses. No policy: only the owner role the app and
-- worker connect as can read or write a coach's post feedback.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;
  ALTER TABLE "public"."PostFeedback" ENABLE ROW LEVEL SECURITY;
  IF has_anon THEN
    REVOKE ALL ON TABLE "public"."PostFeedback" FROM anon;
  END IF;
  IF has_auth THEN
    REVOKE ALL ON TABLE "public"."PostFeedback" FROM authenticated;
  END IF;
END $$;
