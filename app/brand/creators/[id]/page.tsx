"use client";

/**
 * Brand creator-detail page — the coaching desk for one creator, plus the
 * brand's money and matching tools.
 *
 * Owner, 2026-10-23: "it needs to be optimized for me to give feedback as a
 * coach to the creator and understand where they're at right now ... the video
 * should be the main aspect of the page." Brand-org coaches land HERE, so this
 * twin composes the same coaching blocks as `app/community/creators/[id]/page.tsx`
 * (identity, Videos, daily target calendar, Progress log | Reminders, ops tabs),
 * then its brand-only cards in their existing order: payout info, pay
 * customise, the matching library, monthly earnings, posting cadence.
 *
 * Every block that can write takes `readOnly` from the View-as hook: under
 * impersonation the middleware 403s every mutation, so no composer renders.
 */
import { use, useCallback, useEffect, useMemo, useState } from "react";
import { Video } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { CreatorCadenceSection } from "@/components/charts/CreatorCadenceSection";
import {
  MonthlyEarningsCard,
  type CreatorDetailEarningsMonth,
} from "@/components/charts/CreatorDetailChartBand";
import type { DashboardCampaignOption } from "@/lib/community/dashboard-types";
import type { CreatorNowFacts } from "@/lib/org/creator-now";
import { BrandMatchingLibrary } from "@/components/brand/BrandVideoMatchingSection";
import { CreatorPayoutInfoCard } from "@/components/brand/CreatorPayoutInfoCard";
import { CreatorPaymentCustomizeCard } from "@/components/brand/CreatorPaymentCustomizeCard";
import { CreatorMemberOpsCard } from "@/components/community/CreatorMemberOpsCard";
import {
  CreatorIdentityBlock,
  CreatorLoadFailed,
  type CreatorIdentityAccount,
} from "@/components/org/CreatorIdentityBlock";
import { CreatorVideosCard, creatorVideosFetcher } from "@/components/org/CreatorVideosCard";
import { CreatorTargetCalendar } from "@/components/org/CreatorTargetCalendar";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { ProgressLogTimeline } from "@/components/org/ProgressLogTimeline";
import { CreatorRemindersCard } from "@/components/org/CreatorRemindersCard";

interface CreatorDetail {
  id: string;
  name: string | null;
  image: string | null;
  username: string | null;
  joinedAt: string;
  totalViews: number;
  /** SENT + CONFIRMED payments from this brand (GET /api/brand/creators/[id]). */
  totalPaid?: number;
  publicProfileUrl: string | null;
  accounts?: CreatorIdentityAccount[];
}

interface CreatorResponse {
  creator: CreatorDetail;
  /** Contract E. Optional so a stale cached payload still renders. */
  now?: CreatorNowFacts;
  earningsPerMonth: CreatorDetailEarningsMonth[];
  campaignOptions?: DashboardCampaignOption[];
}

export default function BrandCreatorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: creatorId } = use(params);
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [data, setData] = useState<CreatorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  // Bumped after every match/unmatch in the inline matching library AND every
  // Mark Irrelevant / Undo / pay override — remounts the keyed sections (the
  // Videos card and the cadence section), silently refreshes the library (via
  // its refreshToken, preserving optimistic state), and silently refetches the
  // page's own GET (hero totals + earnings) below, which excludes flagged
  // posts server-side.
  const [matchVersion, setMatchVersion] = useState(0);

  // `silent` skips the loading flip so a refetch never collapses the mounted
  // page into the full-page spinner (that would unmount the matching panel
  // mid-session). Stale data stays visible until the fresh payload lands.
  const loadDetail = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetch(`/api/brand/creators/${creatorId}`);
        if (!res.ok) throw new Error("load-failed");
        const body: CreatorResponse = await res.json();
        setData(body);
      } catch {
        toast.error("Failed to load creator");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [creatorId, toast],
  );

  // Stable across re-renders: the Videos card refetches when its fetcher
  // changes, so a fresh one per render would refire on every silent reload.
  const fetchVideos = useMemo(() => creatorVideosFetcher("brand", creatorId), [creatorId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  // Match / irrelevant changes alter the page-level payload server-side
  // (hero totals, earnings and the videos list all exclude marked-irrelevant
  // posts) — refetch it on every bump, silently.
  useEffect(() => {
    if (matchVersion === 0) return;
    loadDetail({ silent: true });
  }, [matchVersion, loadDetail]);

  if (!data) {
    return loading ? (
      <div className="flex items-center justify-center py-24">
        <Spinner size="lg" />
      </div>
    ) : (
      <CreatorLoadFailed onRetry={() => loadDetail()} />
    );
  }

  const { creator } = data;
  const creatorName = creator.name ?? creator.username;

  return (
    <div className="space-y-4">
      {/* No email anywhere on this page, and no brand chips: on the brand lens
          the brand is this org. */}
      <CreatorIdentityBlock
        orgKind="brand"
        creatorId={creatorId}
        name={creator.name}
        username={creator.username}
        image={creator.image}
        joinedAt={creator.joinedAt}
        totalViews={creator.totalViews}
        publicProfileUrl={creator.publicProfileUrl}
        accounts={creator.accounts ?? []}
        deals={data.campaignOptions ?? []}
        now={data.now ?? null}
        readOnly={readOnly}
      />

      {/* matchVersion is in the key, as it was on the Top videos card this
          replaces: a match / irrelevant change remounts it onto fresh rows. */}
      <CreatorVideosCard
        key={`videos-${creatorId}-${matchVersion}`}
        creatorId={creatorId}
        orgKind="brand"
        fetchVideos={fetchVideos}
        campaignOptions={data.campaignOptions ?? []}
        readOnly={readOnly}
        creatorName={creatorName}
      />

      {/* A match / unmatch / irrelevant change regroups videos, so the
          per-day counts and thumbnails refetch with the Videos card above.
          refreshToken, not the key: a remount sent the calendar back to the
          current month while the coach was reading an earlier one. */}
      <CreatorTargetCalendar
        key={`targets-${creatorId}`}
        creatorId={creatorId}
        orgKind="brand"
        readOnly={readOnly}
        creatorName={creatorName}
        refreshToken={matchVersion}
      />

      {/* Notes row: both cards are direct grid children, so each stretches to
          the row and the two columns end level. Reminders are team-visible and
          never shown or sent to the creator. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ProgressLogTimeline orgKind="brand" creatorId={creatorId} readOnly={readOnly} />
        <CreatorRemindersCard orgKind="brand" creatorId={creatorId} readOnly={readOnly} />
      </div>

      <CreatorMemberOpsCard
        memberId={creatorId}
        apiPrefix="/api/brand/creators"
        orgLabel="brand"
        readOnly={readOnly}
      />

      {/* ── BRAND-EXCLUSIVE cards, unchanged and in their existing order ──── */}

      {/* Payout Info, with this brand's Total paid (the old stat strip's
          figure: the route's SENT + CONFIRMED payment sum). Its one home on
          this page, and never on the community twin. */}
      <CreatorPayoutInfoCard creatorId={creatorId} totalPaid={creator.totalPaid} />

      {/* Customize payment — per-creator override of the campaign deal
          (base pay / CPM / view bonuses, each independently inheritable). */}
      <CreatorPaymentCustomizeCard creatorId={creatorId} />

      {/* Daily Discord digest — relocated to the Alerts page's per-creator
          list (owner decision 2026-07-16); CreatorDigestToggleCard removed. */}

      {/* Videos — the matching library IS the whole surface (owner: "the
          matching library should just be that"; the old per-video ledger
          card is gone). The library carries the canonical payout chips,
          click-to-edit pay pills, Mark Irrelevant, self-healing thumbnails
          and post click-throughs. refreshToken (NOT a remount key — a
          remount would wipe optimistic state) silently refetches it when
          anything else bumps matchVersion, and its own onChanged bumps the
          SAME matchVersion so the hero totals, charts and cadence refetch
          too — the irrelevant flag drops the post from every brand
          statistic, not just this card. */}
      {/* Titled after the library's own region ("Matching library"): the
          coaching Videos card above owns "Videos", and two cards with one
          title read as the same thing twice. */}
      <GlassCard>
        <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
          <Video className="mt-0.5 shrink-0 h-4 w-4 text-themed-dim shrink-0" />
          <h2 className="min-w-0 text-body-sm text-themed">Matching library</h2>
        </div>
        <BrandMatchingLibrary
          creatorId={creatorId}
          refreshToken={matchVersion}
          onChanged={() => setMatchVersion((v) => v + 1)}
        />
      </GlassCard>

      <MonthlyEarningsCard earningsPerMonth={data.earningsPerMonth} />

      {/* Posting cadence — calendar heatmap ↔ bars toggle, week/month rollups,
          and a date-filtered video list. Self-contained (fetches its own
          per-creator cadence data, scoped to this brand). Supersedes the old
          standalone Post-Frequency bar card; the bars live behind the toggle.
          Keyed on matchVersion — the video list dedups by UnifiedVideo group. */}
      <CreatorCadenceSection key={`cadence-${matchVersion}`} creatorId={creatorId} />
    </div>
  );
}

// CreatorPayoutInfoBrandView moved to components/brand/CreatorPayoutInfoCard
// (file-size cap) — same redacted brand-side payout view.
