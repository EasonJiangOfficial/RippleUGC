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
import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";

interface PageProps {
  params: Promise<{ communityId: string }>;
}

export default async function CommunityMemberViewPage({ params }: PageProps) {
  const { communityId } = await params;

  return (
    <div className="container mx-auto px-4 py-8">
      {/* Suspense boundary: CommunityMemberTabs reads `?tab=` via
          useSearchParams, which Next requires to be wrapped. */}
      <Suspense fallback={null}>
        <CommunityMemberTabs communityId={communityId} />
      </Suspense>
    </div>
  );
}
