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
import { prisma } from "@/lib/prisma";
import { parseBrandThemeColors } from "@/lib/brand-theme";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";

interface PageProps {
  params: Promise<{ communityId: string }>;
}

export default async function CommunityMemberViewPage({ params }: PageProps) {
  const { communityId } = await params;

  // Apply the community's brand theme at the PAGE level so `--color-primary`
  // covers EVERY tab — the journey trail lives on the Roadmap tab, not Members
  // (the per-tab mount inside MemberLeaderboardClient only themed Members).
  // Also grab the org's Roadmap MASTER toggle (Settings → Features) here —
  // this server component already loads the org row for theming, so riding
  // the flag along on the SAME query avoids a second client-side fetch (the
  // pattern components/layout/Sidebar.tsx uses for the nav instead, since it
  // has no equivalent server-loaded org row to piggyback on).
  const community = await prisma.user.findUnique({
    where: { id: communityId },
    select: { brandColors: true, roadmapEnabled: true },
  });
  const theme = parseBrandThemeColors(community?.brandColors ?? null);

  return (
    <div className="container mx-auto px-4 py-8">
      <BrandThemeStyle colors={theme} />
      {/* Suspense boundary: CommunityMemberTabs reads `?tab=` via
          useSearchParams, which Next requires to be wrapped. */}
      <Suspense fallback={null}>
        <CommunityMemberTabs
          communityId={communityId}
          roadmapEnabled={community?.roadmapEnabled ?? true}
        />
      </Suspense>
    </div>
  );
}
