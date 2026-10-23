-- One Swello creator may back several boosted deals (creator 42 backs Higgsfield and Invo).
-- Exclusivity moves to the account: SwelloAccountMapping.remoteAccountId stays UNIQUE.
DROP INDEX "SwelloCreatorMapping_remoteCreatorId_key";

CREATE INDEX "SwelloCreatorMapping_remoteCreatorId_idx" ON "SwelloCreatorMapping"("remoteCreatorId");
