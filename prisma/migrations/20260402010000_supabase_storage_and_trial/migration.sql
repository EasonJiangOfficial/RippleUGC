-- Phase 1A: Migrate Video storage from S3 to Supabase Storage
-- Step 1: Add storagePath column (nullable first)
ALTER TABLE "Video" ADD COLUMN "storagePath" TEXT;

-- Step 2: Populate storagePath from existing s3Key for existing rows
UPDATE "Video" SET "storagePath" = "s3Key" WHERE "storagePath" IS NULL;

-- Step 3: Make storagePath required and unique
ALTER TABLE "Video" ALTER COLUMN "storagePath" SET NOT NULL;

-- Step 4: Drop old S3 columns
ALTER TABLE "Video" DROP COLUMN "s3Key";
ALTER TABLE "Video" DROP COLUMN "s3Bucket";

-- Step 5: Add unique constraint on storagePath
CREATE UNIQUE INDEX "Video_storagePath_key" ON "Video"("storagePath");

-- Drop old unique constraint on s3Key if it exists
DROP INDEX IF EXISTS "Video_s3Key_key";

-- Phase 1B: Add trialEndsAt for 7-day free trial
ALTER TABLE "User" ADD COLUMN "trialEndsAt" TIMESTAMP(3);
