-- Trial-end → forced pricing decision (no auto-downgrade).
--
-- Additive only (drift-safe): a single boolean column with a default. Every
-- existing row is valid — it becomes `false`, meaning any user already past
-- their trial is routed to /pricing/decide on next access. Once they pick
-- Free or subscribe to Pro, the column flips to `true` and the gate clears.

ALTER TABLE "User"
  ADD COLUMN "trialDecisionMade" BOOLEAN NOT NULL DEFAULT false;
