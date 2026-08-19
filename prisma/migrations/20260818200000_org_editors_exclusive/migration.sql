-- Org-level editor exclusivity (owner, 2026-08-18).
--
-- Editors may hold several seats at once (the Ripple platform pool, a brand,
-- a community) and by default may edit for anyone on Ripple. An org can switch
-- this on to say: our editors do not take on NEW work outside this org.
--
-- Additive and behaviour-preserving: DEFAULT false means every existing org
-- keeps today's open behaviour on deploy. No backfill is needed or wanted.
--
-- The flag is read at the CLAIM/ASSIGN doors only (lib/editor/exclusivity.ts).
-- It is never read on a delivery path, so switching it on cannot strand an
-- in-flight edit or an editor's pay.
--
-- WRITTEN, NOT APPLIED.
ALTER TABLE "User"
  ADD COLUMN "editorsExclusive" BOOLEAN NOT NULL DEFAULT false;
