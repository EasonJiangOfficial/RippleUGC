-- System-health digest re-notify suppression: track the last time an ERROR
-- alert was included in a sent digest, so an ongoing/unresolved incident is
-- NOT re-notified every 10-min tick (only on first occurrence, then again after
-- a long re-notify interval, or after it resolves+reopens).
-- Additive + drift-safe (IF NOT EXISTS guard) — roll-forward only.

ALTER TABLE "SystemAlert"
  ADD COLUMN IF NOT EXISTS "lastDigestedAt" TIMESTAMP(3);
