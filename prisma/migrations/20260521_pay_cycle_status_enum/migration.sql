-- Convert PayCycle.status from String to a real Prisma enum (audit P2-2).
-- PayCycle holds only OPEN/CLOSED/PAID values (verified: zero rows in prod).

CREATE TYPE "PayCycleStatus" AS ENUM ('OPEN', 'CLOSED', 'PAID');

ALTER TABLE "PayCycle" ALTER COLUMN "status" DROP DEFAULT;

ALTER TABLE "PayCycle"
  ALTER COLUMN "status" TYPE "PayCycleStatus"
  USING ("status"::text::"PayCycleStatus");

ALTER TABLE "PayCycle" ALTER COLUMN "status" SET DEFAULT 'OPEN';
