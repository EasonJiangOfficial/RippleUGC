-- Drop the IN-APP warmup product's storage.
--
-- Owner ruling 2026-08-26: "for warmup it's tied to posting with boosted
-- campaigns, thats what auto warmup means, it's handled by swello my partner
-- with phone farms, the autoposting feature on old ripple with bots doesnt
-- work, remove it from the code".
--
-- AUTO-WARMUP IS STILL LIVE: the partner's phone farm warms boosted-campaign
-- accounts off-platform, billed with the post as one action on the premium
-- credit rail. It stores nothing here. What this drops is the IN-APP product:
-- the daily human warmup checklist, the per-post PRE/POST runsheet blocks, the
-- paid add-on, and the alert family derived from their counts.
--
-- All four tables were verified EMPTY in production on 2026-08-08 (0 rows,
-- 0 active paid add-ons) immediately before the original deletion. Nothing is
-- migrated and no user data is lost.
--
-- IF EXISTS throughout: this migration must be replayable against a database
-- where the 2026-08-08 deletion already landed, and against one where it never
-- did.

-- The per-post PRE/POST VA runsheet blocks.
DROP TABLE IF EXISTS "VaWarmupTask";

-- The daily per-(account, UTC day) human warmup checklist.
DROP TABLE IF EXISTS "WarmupTask";

-- The paid VA-warmup add-on (its own Stripe subscription, one row per org).
DROP TABLE IF EXISTS "WarmupEntitlement";

-- The VA trend-alert family. All four of its alert types
-- (VA_WARMUP_BACKLOG / VA_WARMUP_SLOW / VA_WARMUP_STRONG / VA_QUEUE_CLEARED)
-- were thresholds over WarmupTask counts, so the table goes with them.
-- The sibling CreatorTrendAlert / EditorTrendAlert / CampaignTrendAlert
-- tables are NOT warmup-derived and are deliberately untouched.
DROP TABLE IF EXISTS "VaTrendAlert";

-- Only WarmupTask used this enum; dropped after its last dependent table.
DROP TYPE IF EXISTS "WarmupTaskStatus";
