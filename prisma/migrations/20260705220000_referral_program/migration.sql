-- CreateEnum
CREATE TYPE "ReferralAttributionStatus" AS ENUM ('CLICKED', 'SIGNED_UP', 'CONVERTED', 'REVERSED', 'INVALID');

-- CreateEnum
CREATE TYPE "ReferralCommissionStatus" AS ENUM ('PENDING', 'APPROVED', 'PAID', 'REVERSED');

-- CreateEnum
CREATE TYPE "ReferralWithdrawalStatus" AS ENUM ('PENDING', 'PROCESSING', 'PAID', 'FAILED');

-- CreateTable
CREATE TABLE "ReferralProgramSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "referrerRewardCents" INTEGER NOT NULL DEFAULT 2500,
    "attributionWindowDays" INTEGER NOT NULL DEFAULT 30,
    "minWithdrawalCents" INTEGER NOT NULL DEFAULT 2000,
    "stripeCouponId" TEXT,
    "stripePromotionCodeId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReferralProgramSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorReferralCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorReferralCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralAttribution" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "referredUserId" TEXT,
    "referralCodeId" TEXT NOT NULL,
    "status" "ReferralAttributionStatus" NOT NULL DEFAULT 'CLICKED',
    "clickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signedUpAt" TIMESTAMP(3),
    "convertedAt" TIMESTAMP(3),
    "invalidReason" TEXT,
    "stripeSubscriptionId" TEXT,
    "stripeCustomerId" TEXT,
    "ipHash" TEXT,
    "isSelfReferral" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReferralAttribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralCommission" (
    "id" TEXT NOT NULL,
    "attributionId" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" "ReferralCommissionStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "paidAt" TIMESTAMP(3),
    "withdrawalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralCommission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralWithdrawal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" "ReferralWithdrawalStatus" NOT NULL DEFAULT 'PENDING',
    "stripeTransferId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ReferralWithdrawal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CreatorReferralCode_userId_key" ON "CreatorReferralCode"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorReferralCode_code_key" ON "CreatorReferralCode"("code");

-- CreateIndex
CREATE INDEX "CreatorReferralCode_code_idx" ON "CreatorReferralCode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralAttribution_referredUserId_key" ON "ReferralAttribution"("referredUserId");

-- CreateIndex
CREATE INDEX "ReferralAttribution_referrerId_status_idx" ON "ReferralAttribution"("referrerId", "status");

-- CreateIndex
CREATE INDEX "ReferralAttribution_status_convertedAt_idx" ON "ReferralAttribution"("status", "convertedAt");

-- CreateIndex
CREATE INDEX "ReferralAttribution_referralCodeId_idx" ON "ReferralAttribution"("referralCodeId");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCommission_idempotencyKey_key" ON "ReferralCommission"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCommission_attributionId_key" ON "ReferralCommission"("attributionId");

-- CreateIndex
CREATE INDEX "ReferralCommission_referrerId_status_idx" ON "ReferralCommission"("referrerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralWithdrawal_stripeTransferId_key" ON "ReferralWithdrawal"("stripeTransferId");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralWithdrawal_idempotencyKey_key" ON "ReferralWithdrawal"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ReferralWithdrawal_userId_status_idx" ON "ReferralWithdrawal"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralWithdrawal_one_in_flight_per_user_idx" ON "ReferralWithdrawal"("userId") WHERE "status" IN ('PENDING', 'PROCESSING');

-- CreateIndex
CREATE INDEX "ReferralWithdrawal_createdAt_idx" ON "ReferralWithdrawal"("createdAt");

-- AddForeignKey
ALTER TABLE "CreatorReferralCode" ADD CONSTRAINT "CreatorReferralCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralAttribution" ADD CONSTRAINT "ReferralAttribution_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralAttribution" ADD CONSTRAINT "ReferralAttribution_referredUserId_fkey" FOREIGN KEY ("referredUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralAttribution" ADD CONSTRAINT "ReferralAttribution_referralCodeId_fkey" FOREIGN KEY ("referralCodeId") REFERENCES "CreatorReferralCode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralCommission" ADD CONSTRAINT "ReferralCommission_attributionId_fkey" FOREIGN KEY ("attributionId") REFERENCES "ReferralAttribution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralCommission" ADD CONSTRAINT "ReferralCommission_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralCommission" ADD CONSTRAINT "ReferralCommission_withdrawalId_fkey" FOREIGN KEY ("withdrawalId") REFERENCES "ReferralWithdrawal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralWithdrawal" ADD CONSTRAINT "ReferralWithdrawal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
