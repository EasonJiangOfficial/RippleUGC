-- AlterTable
ALTER TABLE "BrandMembership" ADD COLUMN "preferredEditorUserId" TEXT;

-- AddForeignKey
ALTER TABLE "BrandMembership" ADD CONSTRAINT "BrandMembership_preferredEditorUserId_fkey" FOREIGN KEY ("preferredEditorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
