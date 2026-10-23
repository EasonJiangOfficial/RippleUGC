CREATE TYPE "EditorPayoutMethod" AS ENUM ('PAYPAL', 'WISE');
ALTER TABLE "EditorPayoutAccount" ADD COLUMN "payoutMethod" "EditorPayoutMethod" NOT NULL DEFAULT 'PAYPAL';
ALTER TABLE "EditorWithdrawalRequest" ADD COLUMN "payoutMethod" "EditorPayoutMethod" NOT NULL DEFAULT 'PAYPAL';
