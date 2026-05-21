-- Convert User.role from String to a real Prisma enum (audit P2-2).
-- User.role holds only CREATOR/BRAND values (verified in prod).
-- Named AccountRole to avoid clashing with the existing UserRole enum,
-- which gates admin tooling (User.adminRole) — a different concept.

CREATE TYPE "AccountRole" AS ENUM ('CREATOR', 'BRAND');

ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;

ALTER TABLE "User"
  ALTER COLUMN "role" TYPE "AccountRole"
  USING ("role"::text::"AccountRole");

ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'CREATOR';
