-- Creator performance email preference: covers the weekly performance
-- check-in (decline coaching) AND the per-post view-milestone congrats.
-- Defaults ON to match the existing emailOnPost* preference convention;
-- toggled in Settings and honored by both worker senders.
-- Additive + defaulted + drift-safe (IF NOT EXISTS) — roll-forward only.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailOnPerformance" BOOLEAN NOT NULL DEFAULT true;
