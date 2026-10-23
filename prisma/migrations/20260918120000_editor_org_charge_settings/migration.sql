-- Org editors set credits/USD rates the organization owes them per finished
-- video. These rows are not Ripple pay and never enter EditorEarning.
CREATE TABLE "EditorOrgChargeSettings" (
    "id" TEXT NOT NULL,
    "editorUserId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "creditsPerVideoCents" INTEGER NOT NULL DEFAULT 0,
    "usdCentsPerVideo" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorOrgChargeSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EditorOrgChargeSettings_editorUserId_brandId_key" ON "EditorOrgChargeSettings"("editorUserId", "brandId");
CREATE INDEX "EditorOrgChargeSettings_editorUserId_idx" ON "EditorOrgChargeSettings"("editorUserId");
CREATE INDEX "EditorOrgChargeSettings_brandId_idx" ON "EditorOrgChargeSettings"("brandId");

ALTER TABLE "EditorOrgChargeSettings" ADD CONSTRAINT "EditorOrgChargeSettings_credits_nonneg" CHECK ("creditsPerVideoCents" >= 0);
ALTER TABLE "EditorOrgChargeSettings" ADD CONSTRAINT "EditorOrgChargeSettings_usd_nonneg" CHECK ("usdCentsPerVideo" >= 0);

ALTER TABLE "EditorOrgChargeSettings" ADD CONSTRAINT "EditorOrgChargeSettings_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditorOrgChargeSettings" ADD CONSTRAINT "EditorOrgChargeSettings_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- public is exposed through Supabase's Data API. Prisma's service role owns
-- access; RLS with no client policy denies anon/authenticated by default.
ALTER TABLE "public"."EditorOrgChargeSettings" ENABLE ROW LEVEL SECURITY;
