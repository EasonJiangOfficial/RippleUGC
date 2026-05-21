-- Convert User.plan from String to a real Prisma enum (audit P2-2).
-- User.plan holds only FREE/PRO/ADMIN values (verified in prod).

CREATE TYPE "Plan" AS ENUM ('FREE', 'PRO', 'ADMIN');

ALTER TABLE "User" ALTER COLUMN "plan" DROP DEFAULT;

ALTER TABLE "User"
  ALTER COLUMN "plan" TYPE "Plan"
  USING ("plan"::text::"Plan");

ALTER TABLE "User" ALTER COLUMN "plan" SET DEFAULT 'FREE';
