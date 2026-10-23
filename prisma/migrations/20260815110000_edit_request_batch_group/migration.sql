-- The `/auto-edit` deliveries page — batch-folder grouping for EditRequest.
--
-- NULL for every request raised one at a time (the composer's Plan path, the
-- planner slideout, a single send from `/auto-edit`). Set to one shared id,
-- minted once per `POST /api/posts/batch-plan` call, for every item that call
-- sends to the editors, and ONLY when it sent more than one — see the column's
-- doc comment on the EditRequest model in schema.prisma for why no existing
-- column (BatchOperation.batchRunId) could be reused for this.
--
-- Applied to the LOCAL clone (ripple_dev @ localhost:5434) only. Never
-- production. IF NOT EXISTS throughout, matching this tree's convention, so a
-- re-apply to a scratch database that already has the column is a no-op.
ALTER TABLE "EditRequest"
  ADD COLUMN IF NOT EXISTS "batchGroupId" TEXT;

CREATE INDEX IF NOT EXISTS "EditRequest_creatorUserId_batchGroupId_idx"
  ON "EditRequest" ("creatorUserId", "batchGroupId");
