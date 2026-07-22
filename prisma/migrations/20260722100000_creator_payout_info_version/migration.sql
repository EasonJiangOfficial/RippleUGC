-- Recipient-binding foundation (WISE-DESIGN-SPEC §3.5, §6 invariant 5): give
-- CreatorPayoutInfo a monotonic "version" so preview can echo payoutInfoVersion
-- and a POST that echoes a stale version is rejected 409 before the provider
-- claim. Payment / PaymentTransaction already persist "payoutInfoVersion"; this
-- adds the source-of-truth column they snapshot from.
--
-- STRICTLY ADDITIVE — one column only; no column is dropped or retyped. Created
-- NOT NULL DEFAULT 1 so every existing row is version 1 and future inserts
-- start at 1 without a backfill.
--
-- NEVER run against a live DB by this unit — validated with `prisma validate` +
-- `prisma generate` only.

-- AlterTable
ALTER TABLE "CreatorPayoutInfo" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
