-- The creator onboarding page's two DISPLAY-ONLY stamps (/roadmap).
--
-- Additive, defaultless and nullable, exactly like "v1NoticeDismissedAt": no
-- backfill, no existing row changes behaviour, replays from empty. NULL means
-- "never celebrated" / "not dismissed", which is the correct state for every
-- row that exists today.
--
-- Neither column is a completion flag. The roadmap's six steps are computed
-- from live predicates; these two only decide whether the page celebrates and
-- whether it is being shown.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "roadmapCelebratedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "roadmapDismissedAt" TIMESTAMP(3);
