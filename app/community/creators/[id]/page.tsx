"use client";

/**
 * Community LEADER creator-detail page — the coaching desk for one member.
 *
 * Owner, 2026-10-23: "it needs to be optimized for me to give feedback as a
 * coach to the creator and understand where they're at right now ... I have to
 * scroll all the way down to look at the video, when the video should be the
 * main aspect of the page." Top to bottom (the brand twin,
 * `app/brand/creators/[id]/page.tsx`, composes the same blocks):
 *
 *   1. CreatorIdentityBlock — who, where they post, where they are right now
 *   2. CreatorVideosCard    — every video, sortable, a tile opens the post
 *                             slideout (metrics + feedback)
 *   3. CreatorTargetCalendar — did they hit their daily video target
 *   4. Progress log | Reminders, side by side, equal height
 *   5. CreatorMemberOpsCard — roadmap / to-dos / weekly goals / info
 *
 * MONEY-FREE AND EMAIL-FREE: metrics only, no payout cards, no email. The
 * `/api/community/creators/[id]` route is keyed on the member's userId, so the
 * facts aggregate across all their brands and UGC deals.
 *
 * Every block that can write takes `readOnly` from the View-as hook: under
 * impersonation the middleware 403s every mutation, so no composer renders.
 *
 * A coach edits a member's UGC deals and accounts from the identity block
 * (owner, 2026-11-03: "change whatever for them, add deals, change info about
 * deals, connecting accounts via username"). A deal write refetches this
 * payload (`dealTerms`, `archivedDeals`) and remounts the target calendar, so
 * its cells read the new posts per day; an account write refetches only.
 *
 * The coach's Refresh (owner, 2026-11-05: "refresh all of the videos across
 * all of the accounts attached to that student") re-syncs every account, then
 * refetches every block that shows videos or numbers: this payload (views,
 * deals), the Videos card (a new fetcher) and the target calendar (a remount).
 */
import { use, useCallback, useEffect, useMemo, useState } from "react";
import { Spinner } from "@/components/ui/Spinner";
import {
  CreatorIdentityBlock,
  CreatorLoadFailed,
  type CreatorIdentityAccount,
} from "@/components/org/CreatorIdentityBlock";
import { CreatorVideosCard, creatorVideosFetcher } from "@/components/org/CreatorVideosCard";
import { CreatorTargetCalendar } from "@/components/org/CreatorTargetCalendar";
import { CreatorMemberOpsCard } from "@/components/community/CreatorMemberOpsCard";
import { ProgressLogTimeline } from "@/components/org/ProgressLogTimeline";
import { CreatorRemindersCard } from "@/components/org/CreatorRemindersCard";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import type { DashboardCampaignOption } from "@/lib/community/dashboard-types";
import type { CreatorNowFacts } from "@/lib/org/creator-now";
import type { ActiveDeal, ArchivedDeal, CoachDeal, PartnerAccount, StudentAccount } from "@/components/org/coach-api";

interface CreatorDetail {
  id: string;
  name: string | null;
  image: string | null;
  username: string | null;
  joinedAt: string;
  totalViews: number;
  brands: string[];
  publicProfileUrl: string | null;
  accounts?: CreatorIdentityAccount[];
}

interface CreatorResponse {
  creator: CreatorDetail;
  /** Contract E. Optional so a stale cached payload still renders. */
  now?: CreatorNowFacts;
  campaignOptions?: DashboardCampaignOption[];
  /** The student's deals this coach may edit, with or without an account. */
  dealTerms?: CoachDeal[];
  archivedDeals?: ArchivedDeal[];
  /** Every active UGC deal of the student: the coach's deal chips. */
  activeDeals?: ActiveDeal[];
  /** Their archived brand deals: an account left on one is on no UGC deal (never restorable here). */
  archivedBrandDeals?: { id: string; name: string }[];
  /** The student's live accounts with their sync health; never token fields. */
  studentAccounts?: StudentAccount[];
  /** Legacy boosted accounts: listed read-only, they no longer sync. */
  partnerAccounts?: PartnerAccount[];
  /** ISO: the oldest last sync over the accounts with posts (how fresh the numbers are). */
  dataAsOf?: string | null;
  /** The daily sync's UTC hour. */
  dailySyncHourUtc?: number | null;
}

export default function CommunityCreatorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: creatorId } = use(params);
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [data, setData] = useState<CreatorResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Mount-time load, and again after a deal edit. A refetch keeps the page on
  // screen: the spinner shows only while there is no payload yet.
  const [targetsVersion, setTargetsVersion] = useState(0);
  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/community/creators/${creatorId}`);
      if (!res.ok) throw new Error("load-failed");
      const body: CreatorResponse = await res.json();
      setData(body);
    } catch {
      toast.error("Failed to load creator");
    } finally {
      setLoading(false);
    }
  }, [creatorId, toast]);

  // Stable across re-renders: the Videos card refetches when its fetcher
  // changes, so a Refresh hands it a new one.
  const [videosVersion, setVideosVersion] = useState(0);
  const fetchVideos = useMemo(() => {
    void videosVersion;
    return creatorVideosFetcher("community", creatorId);
  }, [creatorId, videosVersion]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  if (!data) {
    return loading ? (
      <div className="flex items-center justify-center py-24">
        <Spinner size="lg" />
      </div>
    ) : (
      <CreatorLoadFailed onRetry={loadDetail} />
    );
  }

  const { creator } = data;
  const creatorName = creator.name ?? creator.username;

  return (
    <div className="space-y-4">
      <CreatorIdentityBlock
        orgKind="community"
        creatorId={creatorId}
        name={creator.name}
        username={creator.username}
        image={creator.image}
        joinedAt={creator.joinedAt}
        totalViews={creator.totalViews}
        publicProfileUrl={creator.publicProfileUrl}
        accounts={creator.accounts ?? []}
        deals={data.campaignOptions ?? []}
        brands={creator.brands}
        now={data.now ?? null}
        readOnly={readOnly}
        dealTerms={data.dealTerms}
        activeDeals={data.activeDeals}
        archivedBrandDeals={data.archivedBrandDeals}
        archivedDeals={data.archivedDeals}
        studentAccounts={data.studentAccounts}
        partnerAccounts={data.partnerAccounts}
        dataAsOf={data.dataAsOf}
        dailySyncHourUtc={data.dailySyncHourUtc}
        onDealsChanged={() => {
          setTargetsVersion((v) => v + 1);
          void loadDetail();
        }}
        onStale={() => void loadDetail()}
        onRefreshed={() => {
          setVideosVersion((v) => v + 1);
          setTargetsVersion((v) => v + 1);
          void loadDetail();
        }}
      />

      <CreatorVideosCard
        key={`videos-${creatorId}`}
        creatorId={creatorId}
        orgKind="community"
        fetchVideos={fetchVideos}
        campaignOptions={data.campaignOptions ?? []}
        readOnly={readOnly}
        creatorName={creatorName}
      />

      <CreatorTargetCalendar
        key={`targets-${creatorId}-${targetsVersion}`}
        creatorId={creatorId}
        orgKind="community"
        readOnly={readOnly}
        creatorName={creatorName}
      />

      {/* Notes row: both cards are direct grid children, so each stretches to
          the row and the two columns end level. Reminders are team-visible and
          never shown or sent to the member. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ProgressLogTimeline orgKind="community" creatorId={creatorId} readOnly={readOnly} />
        <CreatorRemindersCard orgKind="community" creatorId={creatorId} readOnly={readOnly} />
      </div>

      <CreatorMemberOpsCard
        memberId={creatorId}
        apiPrefix="/api/community/creators"
        orgLabel="community"
        readOnly={readOnly}
      />
    </div>
  );
}
