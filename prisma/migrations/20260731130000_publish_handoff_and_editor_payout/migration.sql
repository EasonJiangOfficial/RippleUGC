-- Ripple V2 — (A) the durable external-Sheet handoff marker, and
--                (B) the editor-payout columns + widened status CHECK.
--
-- ⚠️ HAND-WRITTEN AND NOT APPLIED ANYWHERE. There is no local database in the
-- unit worktree that produced this file; it was never run against Postgres. It
-- is additive-only, uses IF NOT EXISTS throughout, and carries NO backfill —
-- every new column lands NULL on every existing row, which is exactly the
-- semantics the app relies on (see below).
--
-- ═══ (A) ScheduledPost.publishHandoff — A SAFETY DEVICE, NOT A LABEL ════════
-- Owner spec Q4: "sheet replaces autoposting for pro and max plan / for lite it
-- uses postforme still". `resolvePublishDestination` decides that in-flight and
-- is INVISIBLE to every recovery sweep: `recoverOverdueScheduledPosts`,
-- `recoverDriveTargetlessShells` and the worker's early-fire re-enqueue all find
-- a SCHEDULED row with a video and targets and push it back onto the publish
-- queue without consulting it. Without a PERSISTED marker, a PRO/MAX post meant
-- for staff handoff is dragged back within ~2 minutes and auto-publishes to the
-- platforms. NULL therefore means "belongs to Ripple's own publish pipeline"
-- (every row today, and every LITE/FREE/ADMIN row forever), and each sweep
-- predicate now filters `publishHandoff IS NULL`.
--
-- ═══ (B) EditorEarning payout columns ═══════════════════════════════════════
-- The original constraint pinned status to 'RECORDED' precisely so that
-- introducing a paid state would require a deliberate, separately-reviewed
-- ALTER. This IS that ALTER. It widens the CHECK to RECORDED | PAID | FAILED —
-- it does NOT pay anyone. Money movement stays gated on EDITOR_PAYOUT_ENABLED,
-- which is absent (⇒ disabled) in every environment. 'PAYABLE' is deliberately
-- NOT added: nothing computes payability, and an unused status invites a code
-- path that assumes one exists.

-- ─── (A1) The handoff enum ──────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PublishHandoff') THEN
    CREATE TYPE "PublishHandoff" AS ENUM ('SHEET_PENDING', 'SHEET_WRITTEN');
  END IF;
END
$$;

-- ─── (A2) The columns. Nullable, no default, no backfill. ───────────────────
ALTER TABLE "ScheduledPost"
  ADD COLUMN IF NOT EXISTS "publishHandoff" "PublishHandoff",
  ADD COLUMN IF NOT EXISTS "publishHandoffAt" TIMESTAMP(3);

-- Sparse index: NULL on every non-handed-off row, so it stays small. Serves the
-- staff handoff queue and the stale-SHEET_PENDING operator sweep. The recovery
-- sweeps do NOT need it — they add `publishHandoff IS NULL` to queries already
-- served by ScheduledPost_status_scheduledAt_idx.
CREATE INDEX IF NOT EXISTS "ScheduledPost_publishHandoff_scheduledAt_idx"
  ON "ScheduledPost" ("publishHandoff", "scheduledAt");

-- ─── (B1) Payout provenance columns on EditorEarning ────────────────────────
ALTER TABLE "EditorEarning"
  ADD COLUMN IF NOT EXISTS "payoutProviderId" TEXT,
  ADD COLUMN IF NOT EXISTS "payoutRail" TEXT,
  ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3);

-- ─── (B2) Widen the status CHECK, and bound the new columns ─────────────────
DO $$
BEGIN
  -- Replace, don't add-alongside: two overlapping CHECKs on one column is how a
  -- later reader concludes the narrow one is dead and drops the wrong one.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_status_recorded_only'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" DROP CONSTRAINT "EditorEarning_status_recorded_only";
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_status_allowed'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_status_allowed"
      CHECK ("status" IN ('RECORDED', 'PAID', 'FAILED'));
  END IF;

  -- A PAID row must carry its provider evidence, and a row that is not PAID
  -- must not carry any. This is what makes "was this editor actually paid?"
  -- answerable from the row alone rather than from a provider dashboard.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_paid_requires_provenance'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_paid_requires_provenance"
      CHECK (
        ("status" = 'PAID'
           AND "payoutProviderId" IS NOT NULL
           AND btrim("payoutProviderId") <> ''
           AND "payoutRail" IN ('WISE', 'PAYPAL')
           AND "paidAt" IS NOT NULL)
        OR
        ("status" <> 'PAID'
           AND "payoutProviderId" IS NULL
           AND "payoutRail" IS NULL
           AND "paidAt" IS NULL)
      );
  END IF;
END
$$;

-- One payout per provider reference — the DB backstop behind the application's
-- "a row that already has a providerId is never re-sent" rule. Partial, so the
-- NULLs (every unpaid row) are not indexed.
CREATE UNIQUE INDEX IF NOT EXISTS "EditorEarning_payoutProviderId_key"
  ON "EditorEarning" ("payoutProviderId")
  WHERE "payoutProviderId" IS NOT NULL;
