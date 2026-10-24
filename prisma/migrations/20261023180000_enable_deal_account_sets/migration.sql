-- Phase 2: remove the legacy campaign-only guard after the reviewed final
-- phase 1 web/worker release, complete old-web admission fence and worker drain.
-- Operator ledger/index prechecks run BEFORE migrate deploy starts this entry;
-- an in-migration unresolved-row check would reject its own unfinished row.
DROP INDEX "DriveWatchFolder_campaignId_key";
