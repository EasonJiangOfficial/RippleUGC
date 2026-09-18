-- Per-video org-charge overrides. Null row = the editor's default rate.
CREATE TABLE "EditorOrgChargeVideoRate" (
    "id" TEXT NOT NULL,
    "editorUserId" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "creditsPerVideoCents" INTEGER NOT NULL,
    "usdCentsPerVideo" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorOrgChargeVideoRate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EditorOrgChargeVideoRate_editorUserId_scheduledPostId_key" ON "EditorOrgChargeVideoRate"("editorUserId", "scheduledPostId");
CREATE INDEX "EditorOrgChargeVideoRate_editorUserId_idx" ON "EditorOrgChargeVideoRate"("editorUserId");
CREATE INDEX "EditorOrgChargeVideoRate_scheduledPostId_idx" ON "EditorOrgChargeVideoRate"("scheduledPostId");

ALTER TABLE "EditorOrgChargeVideoRate" ADD CONSTRAINT "EditorOrgChargeVideoRate_credits_nonneg" CHECK ("creditsPerVideoCents" >= 0);
ALTER TABLE "EditorOrgChargeVideoRate" ADD CONSTRAINT "EditorOrgChargeVideoRate_usd_nonneg" CHECK ("usdCentsPerVideo" >= 0);

ALTER TABLE "EditorOrgChargeVideoRate" ADD CONSTRAINT "EditorOrgChargeVideoRate_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditorOrgChargeVideoRate" ADD CONSTRAINT "EditorOrgChargeVideoRate_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- public is exposed through Supabase's Data API. Prisma's service role owns
-- access; RLS with no client policy denies anon/authenticated by default.
ALTER TABLE "public"."EditorOrgChargeVideoRate" ENABLE ROW LEVEL SECURITY;
