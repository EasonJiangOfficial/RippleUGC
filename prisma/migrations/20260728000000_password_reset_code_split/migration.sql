-- Split password-reset codes off User.verificationCode / verificationExpiry.
--
-- WHY: those two columns were shared by email-verification (register /
-- resend-verification / verify-email) AND password-reset (forgot-password /
-- reset-password). A re-register mid-reset (or vice-versa) silently overwrote
-- the in-flight code, and either flow's code structurally satisfied the
-- other's timingSafeEqual check (#15 / FIX_TASKS).
--
-- Purely ADDITIVE: two new nullable columns. No backfill — any in-flight reset
-- code still sitting in verificationCode at deploy time will stop matching
-- reset-password (which now reads passwordResetCode). That window is at most
-- 15 minutes; the user just requests a fresh code. Email-verification keeps
-- using verificationCode unchanged.
--
-- NO RLS BLOCK IS NEEDED. "User" predates the 20260717000000 baseline and
-- already has RLS enabled; adding a column to an RLS-enabled table inherits
-- that protection. This migration CREATEs no table.

ALTER TABLE "User" ADD COLUMN "passwordResetCode" TEXT;
ALTER TABLE "User" ADD COLUMN "passwordResetExpiry" TIMESTAMP(3);
