-- Editor workflow fields on ScheduledPost.
--
-- Layered on top of the creator's `creativePhase`: an org video editor works a
-- row while the creator has it in EDITING. This tracks the editor's own
-- sub-workflow (NOT_STARTED -> IN_PROGRESS -> DONE) plus the timing stamps used
-- by the leader/manager editor-productivity analytics.
--
-- Additive + backwards-compatible: every existing row reads editorState =
-- 'NOT_STARTED'; the timestamp/credit columns are nullable.

ALTER TABLE "ScheduledPost"
  ADD COLUMN "editorState" TEXT NOT NULL DEFAULT 'NOT_STARTED',
  ADD COLUMN "editStartedAt" TIMESTAMP(3),
  ADD COLUMN "editDoneAt" TIMESTAMP(3),
  ADD COLUMN "editedByUserId" TEXT;

-- Editor-productivity read path: group DONE rows per editor.
CREATE INDEX "ScheduledPost_editedByUserId_editorState_idx"
  ON "ScheduledPost" ("editedByUserId", "editorState");
