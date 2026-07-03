-- Shareable staff-invite links (team) — one reusable URL an org OWNER shares
-- so an EDITOR/VA/MANAGER can register (choosing their own password) and be
-- auto-attached to the org as that role.
--
-- Distinct from BrandInvite (single-use, email-bound CREATOR magic link):
-- this is a REUSABLE link. The role is server-set from the token (an invitee
-- can never pick/escalate it) and the flow is money-free (it only grants a
-- BrandTeamMember staff seat). One active link per (org, role) is the norm —
-- regenerating revokes the old (sets "revokedAt") and inserts a new token.
--
-- Pure additive DDL: a new table + its indexes + a cascade FK to "User". No
-- existing column is dropped or altered.
CREATE TABLE "TeamInvite" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "maxUses" INTEGER,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TeamInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TeamInvite_token_key" ON "TeamInvite"("token");
CREATE INDEX "TeamInvite_brandId_idx" ON "TeamInvite"("brandId");
CREATE INDEX "TeamInvite_token_idx" ON "TeamInvite"("token");
CREATE INDEX "TeamInvite_brandId_role_idx" ON "TeamInvite"("brandId", "role");

ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_brandId_fkey"
  FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS lockdown: new public tables ship locked (only the BYPASSRLS service /
-- Prisma superuser connection reads them) — matches the 2026-06-30 RLS
-- re-enable sweep (#504) and the editor_role / ultra_phase0 pattern. RLS-on +
-- zero policies = deny-all for anon + authenticated; the REVOKE is
-- defence-in-depth so the Supabase REST API cannot reach the table.
ALTER TABLE "TeamInvite" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "TeamInvite" FROM anon, authenticated;
