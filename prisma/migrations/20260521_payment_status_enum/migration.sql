-- Convert Payment.status from String to a real Prisma enum (audit P2-2).
-- Payment holds only PENDING/APPROVED/SENT/CONFIRMED/FAILED values
-- (verified: zero rows in prod).

CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'APPROVED', 'SENT', 'CONFIRMED', 'FAILED');

ALTER TABLE "Payment" ALTER COLUMN "status" DROP DEFAULT;

ALTER TABLE "Payment"
  ALTER COLUMN "status" TYPE "PaymentStatus"
  USING ("status"::text::"PaymentStatus");

ALTER TABLE "Payment" ALTER COLUMN "status" SET DEFAULT 'PENDING';
