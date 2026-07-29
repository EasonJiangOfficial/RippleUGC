-- CreateEnum
CREATE TYPE "OrgResourceKind" AS ENUM ('IMAGE', 'PDF', 'VIDEO', 'LINK');

-- CreateTable
CREATE TABLE "OrgResourceFolder" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrgResourceFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgResource" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "folderId" TEXT,
    "kind" "OrgResourceKind" NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT,
    "storagePath" TEXT,
    "mimeType" TEXT,
    "sizeBytes" BIGINT,
    "filename" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrgResource_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrgResourceFolder_brandId_idx" ON "OrgResourceFolder"("brandId");

-- CreateIndex
CREATE INDEX "OrgResourceFolder_brandId_parentId_idx" ON "OrgResourceFolder"("brandId", "parentId");

-- CreateIndex
CREATE INDEX "OrgResource_brandId_idx" ON "OrgResource"("brandId");

-- CreateIndex
CREATE INDEX "OrgResource_brandId_folderId_idx" ON "OrgResource"("brandId", "folderId");

-- AddForeignKey
ALTER TABLE "OrgResourceFolder" ADD CONSTRAINT "OrgResourceFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "OrgResourceFolder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgResource" ADD CONSTRAINT "OrgResource_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "OrgResourceFolder"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS (post-baseline tables must enable in the same migration — see docs/SECURITY.md)
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'OrgResourceFolder');
  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'OrgResource');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'OrgResourceFolder');
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'OrgResource');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'OrgResourceFolder');
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'OrgResource');
  END IF;
END $$;
