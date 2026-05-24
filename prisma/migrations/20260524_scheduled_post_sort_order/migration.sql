-- FIX 4: Drag-and-drop reorder + cross-phase move on the planner table.
--
-- Adds `sortOrder` (Int, NOT NULL, default 0) to ScheduledPost. The
-- planner sorts each (phase, brandGroup) section by `sortOrder DESC` so
-- newer rows naturally land at the top. The client uses fractional
-- indexing (midpoint between adjacent rows) to reorder without
-- touching unrelated siblings — see lib/planner/sort-order.ts.
--
-- Additive + drift-safe:
--   1. Column added with DEFAULT 0 → no Postgres rewrite on a large
--      table; existing rows pick up 0 instantly.
--   2. Backfill UPDATE seeds each existing row with a bounded integer
--      derived from createdAt — `EXTRACT(EPOCH FROM createdAt)::int`
--      gives Unix seconds (no gap multiplier — we'd otherwise overflow
--      INT32 for any 2009+ row). The first DnD drop in a section will
--      compute a midpoint between adjacent epoch-second values; if the
--      section has rows created within 1s of each other (rare) the
--      rebalance flag will trip and produce a clean integer sequence.
--   3. NOT NULL is implied by `DEFAULT 0`; Prisma's `Int @default(0)`
--      generates `INTEGER NOT NULL DEFAULT 0`.
--
-- The backfill only touches rows still at the sentinel `0` value so
-- re-running the migration (fresh checkout against a partially-migrated
-- DB) is idempotent.
--
-- Note: epoch-seconds will overflow INT32 in January 2038. By that
-- point this table will almost certainly have rebalanced many times
-- over via POST /api/posts/rebalance-sort-order, so the bound is fine
-- for the foreseeable life of the column.

ALTER TABLE "ScheduledPost"
  ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- Seed sortOrder for legacy rows from createdAt's epoch seconds.
-- Codex pass-1 P2.4: clamp first (BIGINT-safe LEAST), then cast — a
-- pathological future createdAt could otherwise overflow INT32 before
-- the LEAST() runs. The clamp matches the app/API max (2_000_000_000)
-- so any subsequent PATCH that lands at the ceiling still passes the
-- zod gate without re-clamping.
UPDATE "ScheduledPost"
  SET "sortOrder" = LEAST(
    2000000000::bigint,
    GREATEST(1::bigint, FLOOR(EXTRACT(EPOCH FROM "createdAt"))::bigint)
  )::int
  WHERE "sortOrder" = 0;

-- Index helps the planner's section render: ORDER BY sortOrder DESC
-- under (userId, creativePhase) is the hottest read path.
CREATE INDEX IF NOT EXISTS "ScheduledPost_userId_creativePhase_sortOrder_idx"
  ON "ScheduledPost" ("userId", "creativePhase", "sortOrder" DESC);
