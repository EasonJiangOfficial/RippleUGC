-- AlterTable
ALTER TABLE "InspirationVideo" ADD COLUMN     "mediaUrl" TEXT,
ADD COLUMN     "transcript" TEXT;

-- AlterTable
ALTER TABLE "PublicCreatorVideo" ADD COLUMN     "mediaUrl" TEXT,
ADD COLUMN     "transcript" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "dailyUploadCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "dailyUploadDate" TIMESTAMP(3);
