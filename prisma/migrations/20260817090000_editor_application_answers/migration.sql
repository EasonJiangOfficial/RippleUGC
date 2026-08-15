-- Ripple V2 — THE EDITOR APPLICATION ACTUALLY ASKS QUESTIONS.
--
-- Owner, 2026-08-15, verbatim: *"for the application there should be questions
-- right now I just click the button and it just sends it, it also doesnt
-- collect my email or anything"*. `/become-editor` posted an empty body; the
-- form now carries portfolio links, experience, software, capacity, turnaround
-- and a Discord handle, and they have to land somewhere.
--
-- ADDITIVE ONLY: three NULLABLE columns, no default, no drop, no rename, no
-- type change. Every existing row (an editor an admin added directly) stays
-- valid and reads as NULL — which is the truth, they never filled a form in.
--
-- ⚠️ IDEMPOTENT, same convention as 20260815100000_editor_org_applications in
-- this tree: re-applying to a scratch/dev database that already has these
-- columns is a no-op, not a P3018.
--
-- NO NEW TABLE, so no RLS block is needed: "EditorProfile" already has RLS
-- enabled from the migration that created it, and that setting is per-table,
-- not per-column.
--
-- Applied to the LOCAL clone (ripple_dev @ localhost:5434) only. Never
-- production.

ALTER TABLE "EditorProfile"
  ADD COLUMN IF NOT EXISTS "applicationAnswers"  JSONB,
  ADD COLUMN IF NOT EXISTS "portfolioUrl"        TEXT,
  ADD COLUMN IF NOT EXISTS "weeklyVideoCapacity" INTEGER;
