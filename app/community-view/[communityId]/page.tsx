/**
 * CREATOR-FACING community page (member view).
 *
 * Reached when a creator clicks a "Community" card on /campaigns. This is a
 * COMPLETELY DIFFERENT surface from the normal campaign detail — it shows the
 * OTHER creators in the community, their videos and metrics, in a leaderboard
 * ranked by views with the viewer highlighted. NO money/earnings/payment
 * anywhere.
 *
 * Lives OUTSIDE the leader-guarding `app/community/layout.tsx` (that layout
 * bounces non-leaders to /dashboard, which would lock members out). Access is
 * enforced server-side by the member-guarded
 * `GET /api/community/[communityId]/members-view` (403 for non-members).
 *
 * `[communityId]` is the COMMUNITY org id directly. The campaigns "Community"
 * card link (handled during integration) points here. See
 * docs/plans/community-feature.md.
 */
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";
import { parseBrandThemeColors } from "@/lib/brand-theme";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";

interface PageProps {
  params: Promise<{ communityId: string }>;
}

/**
 * CREATOR-FACING community member page.
 *
 * SERVER-AUTHORIZED before ANY org field is read (codex finding 13). This page
 * previously read `User.brandColors` with NO auth — an unauthenticated or
 * non-member visitor could probe a community's branding (and, once the
 * Opportunities flag was added, would read it too). The authorization now runs
 * FIRST, ordered so a non-member is denied BEFORE the sensitive org fields
 * (`brandColors`, `opportunitiesEnabled`) are ever selected:
 *
 *   1. session identity (impersonation-aware) — no session → notFound().
 *   2. the target is a real role=BRAND, orgType=COMMUNITY org — else notFound().
 *   3. a live BrandMembership for the acting user — else notFound().
 *   4. ONLY THEN read brandColors + opportunitiesEnabled and hand the validated
 *      flag to CommunityMemberTabs (which omits the Opportunities tab and resets
 *      a disabled `?tab=opportunities` deep-link when the flag is false).
 *
 * `notFound()` (not a 403) is used throughout so a non-member learns nothing
 * about the community — including whether Opportunities is enabled.
 */
export default async function CommunityMemberViewPage({ params }: PageProps) {
  const { communityId } = await params;

  // 1. Authenticate — identity comes from the SESSION, never the client. A
  //    leader "viewing as" a member resolves to the impersonated creator.
  const { userId: sessionUserId, error } = await requireSession();
  if (error || !sessionUserId) notFound();
  const acting = await resolveActingUserId(sessionUserId);
  const userId = acting.actingUserId ?? sessionUserId;

  // 1b. CJ-7: an active impersonation is bound to ITS OWN community (leaderId).
  // A leader of A "viewing as" a member who is ALSO shared with community B must
  // not render B's member page (board + branding + opportunitiesEnabled) through
  // the impersonation. Reconcile the impersonation's leaderId against the URL
  // communityId BEFORE any org field is read → notFound() (learns nothing). The
  // member's OWN, non-impersonated access is unaffected (impersonating=false).
  if (acting.impersonating && acting.leaderId !== communityId) notFound();

  // 2. The target must be a real role=BRAND, orgType=COMMUNITY org. Selected
  //    WITHOUT brandColors/opportunitiesEnabled — existence/type only, so no
  //    org data or feature-flag state is read for a would-be non-member yet.
  const org = await prisma.user.findUnique({
    where: { id: communityId },
    select: { role: true, orgType: true },
  });
  if (!org || org.role !== "BRAND" || org.orgType !== COMMUNITY_ORG_TYPE) {
    notFound();
  }

  // 3. Live membership — a non-member is denied HERE, before any org field or
  //    the Opportunities flag is read. Ordered ahead of the field read so a
  //    non-member never learns the flag (codex finding 13).
  const membership = await prisma.brandMembership.findUnique({
    where: {
      brandId_creatorId: { brandId: communityId, creatorId: userId },
    },
    select: { id: true },
  });
  if (!membership) notFound();

  // 4. ONLY NOW read the org fields. brandColors themes every tab;
  //    opportunitiesEnabled gates the member Opportunities tab. Fail CLOSED
  //    (`?? false`) — a missing flag never leaves the tab silently reachable.
  const communityFields = await prisma.user.findUnique({
    where: { id: communityId },
    select: { brandColors: true, opportunitiesEnabled: true },
  });
  const theme = parseBrandThemeColors(communityFields?.brandColors ?? null);
  const opportunitiesEnabled = communityFields?.opportunitiesEnabled ?? false;

  return (
    <div className="container mx-auto px-4 py-8">
      <BrandThemeStyle colors={theme} />
      {/* Suspense boundary: CommunityMemberTabs reads `?tab=` via
          useSearchParams, which Next requires to be wrapped. */}
      <Suspense fallback={null}>
        <CommunityMemberTabs
          communityId={communityId}
          opportunitiesEnabled={opportunitiesEnabled}
        />
      </Suspense>
    </div>
  );
}
