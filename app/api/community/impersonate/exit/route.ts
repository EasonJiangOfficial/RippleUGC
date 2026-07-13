/**
 * POST /api/community/impersonate/exit — end the current read-only "View as"
 * session.
 *
 * SHARED exit handler for BOTH community and brand impersonation (the cookie +
 * audit model are identical; only the start-route authorization differs). This
 * route is intentionally exempt from the middleware mutation block (it is the
 * only non-GET path allowed while the impersonation cookie is present) so a
 * leader can always exit. `endImpersonation` closes the live audit row
 * (`endedAt`) and returns a cookie-clearing directive; we still require a
 * logged-in session so anonymous callers cannot poke this endpoint.
 *
 * Returns a `home` path so the banner returns the leader to the right dashboard:
 * a COMMUNITY leader lands on /community/dashboard, a plain brand owner/manager
 * on /brand/dashboard. Resolved from the leader's controlled org (the session
 * user, owner OR team manager) — not the impersonated creator.
 *
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { endImpersonation } from "@/lib/community";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const COMMUNITY_HOME = "/community/dashboard";
const BRAND_HOME = "/brand/dashboard";

/**
 * Resolve where to send the leader after exiting: their community dashboard if
 * they control a COMMUNITY org, else the brand dashboard. Best-effort — any
 * failure falls back to the brand home (the broadest leader surface).
 */
async function resolveLeaderHome(): Promise<string> {
  const brand = await requireBrandSession();
  if (brand.error) return BRAND_HOME;
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  return org?.orgType === COMMUNITY_ORG_TYPE ? COMMUNITY_HOME : BRAND_HOME;
}

async function postHandler() {
  const { error } = await requireSession();
  if (error) return error;

  const home = await resolveLeaderHome();
  const result = await endImpersonation();

  const res = NextResponse.json({ ok: true, home });
  if (result) {
    res.cookies.set(result.cookie);
  }
  return res;
}

export const POST = withJsonErrorBoundary("community/impersonate/exit POST", postHandler);
