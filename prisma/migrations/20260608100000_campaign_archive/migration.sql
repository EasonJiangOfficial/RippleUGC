-- Campaign soft-archive: downgrade reconcile flow.
-- When a creator's effective plan drops below their active campaign count, the
-- campaigns they don't keep are ARCHIVED (soft, reversible) rather than deleted.
-- Drift-safe (IF NOT EXISTS guards) — roll-forward only, no data loss.

-- 1. archivedAt: timestamp the campaign was archived. NULL = active (default).
ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

-- 2. archiveReason: "DOWNGRADE" | "MANUAL" (free-form text, no enum).
ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "archiveReason" TEXT;

-- 3. Index the active-campaigns hot path: count/list of a user's NON-archived
--    campaigns drives every plan gate, so make (userId, archivedAt) fast.
CREATE INDEX IF NOT EXISTS "Campaign_userId_archivedAt_idx"
  ON "Campaign" ("userId", "archivedAt");
