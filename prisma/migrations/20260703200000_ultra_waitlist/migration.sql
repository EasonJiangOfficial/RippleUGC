-- Ultra WAITLIST: qualified "Apply for Ultra" applicants join a waitlist
-- (replaces the Calendly booking redirect — owner will re-wire Calendly later).
-- Deduped by email; userId is stamped when the applicant is logged in.

-- CreateTable
CREATE TABLE "UltraWaitlist" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UltraWaitlist_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UltraWaitlist_email_key" ON "UltraWaitlist"("email");
CREATE INDEX "UltraWaitlist_userId_idx" ON "UltraWaitlist"("userId");
CREATE INDEX "UltraWaitlist_createdAt_idx" ON "UltraWaitlist"("createdAt");

-- RLS lockdown: new public tables ship locked (only the BYPASSRLS service /
-- Prisma superuser connection reads them) — matches the 2026-06-30 RLS
-- re-enable sweep (#504) and the editor_role / va_warmup_queue / warmup
-- entitlement pattern. RLS-on + zero policies = deny-all for anon +
-- authenticated; the REVOKE is defence-in-depth so the Supabase REST API cannot
-- reach the table (it holds applicant emails — never client-reachable).
ALTER TABLE "UltraWaitlist" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "UltraWaitlist" FROM anon, authenticated;
