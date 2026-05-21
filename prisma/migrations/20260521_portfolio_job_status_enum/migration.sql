-- Convert PortfolioJob.status from String to a real Prisma enum (audit P2-2).
-- The PortfolioJob table holds only QUEUED/RUNNING/SUCCEEDED/FAILED values
-- (verified: zero rows in prod), so the USING cast is total.

-- 1. Create the enum type.
CREATE TYPE "PortfolioJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- 2. Drop the text default so the column can change type.
ALTER TABLE "PortfolioJob" ALTER COLUMN "status" DROP DEFAULT;

-- 3. Convert the column, casting each existing value through text.
ALTER TABLE "PortfolioJob"
  ALTER COLUMN "status" TYPE "PortfolioJobStatus"
  USING ("status"::text::"PortfolioJobStatus");

-- 4. Re-add the default, now as the enum value.
ALTER TABLE "PortfolioJob" ALTER COLUMN "status" SET DEFAULT 'QUEUED';
