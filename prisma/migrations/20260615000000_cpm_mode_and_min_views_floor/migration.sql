-- feat(pay): CPM add-or-replace mode + starting-views floor
--
-- 1. Campaign gains cpmMode (ADD | REPLACE — how the CPM lane composes with
--    the base+bonus lane; ADD is today's behavior) and cpmMinViews (the floor
--    where CPM starts counting; null/0 = from the first view).
-- 2. PlatformPost gains the matching *Snapshot columns (CREATE-only at sync
--    time, same pattern as the existing cpm*Snapshot fields) so a later mode
--    or floor edit never reprices an already-synced post.
-- 3. CreatorPaymentOverride gains the matching per-creator override slots
--    (NULL = inherit the campaign value, like every other override column).
--
-- Additive + drift-safe (IF NOT EXISTS guards) — roll-forward only, no
-- backfill needed: the defaults (ADD + no floor) express today's behavior
-- exactly, so every existing campaign / snapshot / override is byte-identical.

-- ── 1. Campaign ─────────────────────────────────────────────────────────────
ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "cpmMode" TEXT NOT NULL DEFAULT 'ADD',
  ADD COLUMN IF NOT EXISTS "cpmMinViews" INTEGER;

-- ── 2. PlatformPost snapshot (CREATE-only, like the existing cpm snapshot) ──
ALTER TABLE "PlatformPost"
  ADD COLUMN IF NOT EXISTS "cpmModeSnapshot" TEXT NOT NULL DEFAULT 'ADD',
  ADD COLUMN IF NOT EXISTS "cpmMinViewsSnapshot" INTEGER;

-- ── 3. CreatorPaymentOverride (NULL = inherit) ──────────────────────────────
ALTER TABLE "CreatorPaymentOverride"
  ADD COLUMN IF NOT EXISTS "cpmMode" TEXT,
  ADD COLUMN IF NOT EXISTS "cpmMinViews" INTEGER;
