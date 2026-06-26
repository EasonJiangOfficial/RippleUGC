-- Per-step opt-in: when TRUE, completing this RoadmapStep notifies the WHOLE
-- community team (owner + all team members), not only those who opted into
-- global roadmap alerts. Default false → unflagged steps behave exactly as
-- before (owner + globally-opted-in managers).
ALTER TABLE "RoadmapStep" ADD COLUMN "notifyTeamOnComplete" BOOLEAN NOT NULL DEFAULT false;
