-- Dual-account: let a brand-side human (role=BRAND owner OR a brand team
-- member — editor/VA/manager, global role CREATOR) ALSO be a creator under the
-- same login. `isCreatorEnabled` gates the creator surfaces in middleware.ts
-- (the creator-route wall + the editor/VA confinement exemptions) via the JWT
-- claim minted in lib/auth.ts. Defaults FALSE so every existing row keeps its
-- current behavior (no creator surface until the human opts in). Additive, no
-- backfill needed; disabling later only re-locks the surfaces — it never
-- deletes any creator data.
ALTER TABLE "User" ADD COLUMN "isCreatorEnabled" BOOLEAN NOT NULL DEFAULT false;
