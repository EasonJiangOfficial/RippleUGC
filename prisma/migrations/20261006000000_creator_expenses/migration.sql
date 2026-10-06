-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "spentOn" DATE NOT NULL,
    "category" TEXT NOT NULL,
    "note" TEXT,
    "repeatsMonthly" BOOLEAN NOT NULL DEFAULT false,
    "endsOn" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Expense_userId_spentOn_idx" ON "Expense"("userId", "spentOn");

-- CreateIndex
CREATE INDEX "Expense_campaignId_idx" ON "Expense"("campaignId");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ROW LEVEL SECURITY (REQUIRED, docs/SECURITY.md): same role-guarded idiom as
-- 20260927150000_discord_format_digest. No policy: only the owner role the
-- app and worker connect as can read or write a creator's expenses.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;
  ALTER TABLE "public"."Expense" ENABLE ROW LEVEL SECURITY;
  IF has_anon THEN
    REVOKE ALL ON TABLE "public"."Expense" FROM anon;
  END IF;
  IF has_auth THEN
    REVOKE ALL ON TABLE "public"."Expense" FROM authenticated;
  END IF;
END $$;
