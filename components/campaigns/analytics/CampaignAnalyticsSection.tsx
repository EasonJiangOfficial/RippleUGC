"use client";

/**
 * CREATOR-FACING per-campaign ANALYTICS section (client).
 *
 * The community-member-view-style analytics a creator sees when they click into
 * a BRAND-SPONSORED campaign: hero KPIs (Creators · Videos · Views · YOUR
 * earnings), reach/cadence trends, cohort roster health, and top content — all
 * scoped to THIS campaign's cohort by the participant-guarded
 * `GET /api/campaigns/[id]/analytics`.
 *
 * Additive: rendered ALONGSIDE the existing campaign surfaces (posting,
 * matching, settings, leaderboard, the viewer's own earnings panel) — never
 * replacing them.
 *
 * Renders nothing when the API reports `eligible: false` (own / creator-only /
 * community campaigns) or on a fetch failure — so non-brand-sponsored campaigns
 * are untouched and no broken card ever appears.
 *
 * MONEY: the ONLY money rendered is the viewer's OWN earnings ("Your earnings"
 * hero card — the API computes it from THEIR posts only). Peers' money never
 * arrives and is never rendered. Peer emails never arrive either.
 *
 * SOLO COHORT: analytics render even when the viewer is the only creator —
 * a small "just you so far" note replaces peer expectations.
 *
 * Client-safe imports only: pure type modules + chart-kit primitives — never a
 * server barrel.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { motion } from "framer-motion";
import {
  BarChart3,
  Users,
  Video,
  Eye,
  Wallet,
  ChevronDown,
  AlertCircle,
} from "lucide-react";
import type { ComponentType } from "react";
import type { CampaignAnalyticsResponse } from "@/lib/campaigns/creator-analytics/types";
import type {
  DashboardWindow,
  KpiDelta,
} from "@/lib/community/dashboard-types";
import {
  ACCENT,
  DeltaPill,
  fmtCompact,
  fmtCurrency,
} from "@/app/community/dashboard/charts/chart-kit";

/**
 * The recharts-heavy chart bundle (Trends · Creators · Content) is lazy-loaded
 * with `ssr: false` so recharts stays out of the initial paint — the section
 * header and hero KPI row render immediately while it hydrates.
 */
const CampaignAnalyticsCharts = dynamic(
  () => import("./CampaignAnalyticsCharts"),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-5">
        <div className="chart-card skeleton-shimmer h-[372px]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="chart-card skeleton-shimmer h-[292px]" />
          ))}
        </div>
      </div>
    ),
  },
);

interface HeroCardSpec {
  label: string;
  value: string;
  icon: ComponentType<{ className?: string }>;
  /** Accent hue (a `--chart-*` var) for the icon chip + top hairline. */
  accent: string;
  /** 30d-vs-prior-30d delta pill; omitted on headcount/earnings cards. */
  delta?: KpiDelta;
  /** Quiet footnote (e.g. the earnings card's privacy note). */
  note?: string;
}

/** One hero KPI card — the member-view hero card design, campaign-flavored. */
function HeroCard({ card, index }: { card: HeroCardSpec; index: number }) {
  const Icon = card.icon;
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1], delay: index * 0.07 }}
      className="chart-card relative flex flex-col overflow-hidden p-5"
    >
      {/* Accent hairline + soft corner glow for hierarchy. */}
      <span
        aria-hidden
        className="absolute inset-x-0 top-0 h-[3px]"
        style={{ background: card.accent }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full opacity-[0.10] blur-2xl"
        style={{ background: card.accent }}
      />

      <div className="flex items-start justify-between">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
          {card.label}
        </p>
        <span
          aria-hidden
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
          style={{
            background: `color-mix(in srgb, ${card.accent} 14%, transparent)`,
            color: card.accent,
          }}
        >
          <Icon className="h-[18px] w-[18px]" />
        </span>
      </div>

      <p className="nums mt-3 text-[32px] font-bold leading-none tracking-tight text-themed">
        {card.value}
      </p>

      <div className="mt-3 flex items-center gap-2">
        {card.delta && (
          <>
            <DeltaPill
              direction={card.delta.direction}
              deltaPct={card.delta.deltaPct}
            />
            <span className="text-[11px] font-medium text-themed-dim">
              {card.delta.deltaPct === null
                ? "new this period"
                : "vs. prior 30 days"}
            </span>
          </>
        )}
        {card.note && (
          <span className="text-[11px] font-medium text-themed-dim">
            {card.note}
          </span>
        )}
      </div>
    </motion.div>
  );
}

/**
 * Per-campaign analytics section. Renders NOTHING (returns null) until the API
 * confirms `eligible: true` — so it never appears on own / creator-only /
 * community campaigns, and never flashes an empty card while loading.
 */
export function CampaignAnalyticsSection({
  campaignId,
}: {
  campaignId: string;
}) {
  const [data, setData] = useState<CampaignAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [window, setWindow] = useState<DashboardWindow>("30d");
  /** Failed window-toggle refetch (we keep the loaded data + show a banner). */
  const [refetchError, setRefetchError] = useState(false);
  // Monotonic request id so a slow earlier window fetch can't overwrite a newer
  // one (rapid 30d↔90d toggling): only the latest request applies its result.
  const requestIdRef = useRef(0);

  // A campaignId swap must NEVER render the previous campaign's cohort (or its
  // "Your earnings") — drop the stale bundle during render (no stale frame),
  // discard any in-flight fetch for the old campaign, and reset the controls.
  // The fetch effect below then loads the new campaign; if that request fails,
  // data is already null so the section stays hidden instead of keeping the
  // old campaign's numbers on screen.
  const renderedCampaignRef = useRef(campaignId);
  if (renderedCampaignRef.current !== campaignId) {
    renderedCampaignRef.current = campaignId;
    requestIdRef.current++;
    setData(null);
    setLoading(true);
    setRefetchError(false);
    setWindow("30d");
  }

  const fetchData = useCallback(
    (w: DashboardWindow) => {
      if (!campaignId) return;
      const reqId = ++requestIdRef.current;
      setLoading(true);
      setRefetchError(false);

      fetch(`/api/campaigns/${campaignId}/analytics?window=${w}`)
        .then((res) =>
          res.ok ? (res.json() as Promise<CampaignAnalyticsResponse>) : null,
        )
        .then((payload) => {
          if (reqId !== requestIdRef.current) return; // superseded
          if (payload) {
            setData(payload);
          } else {
            // Initial failure → stay hidden (additive section); a failed window
            // refetch over good data keeps the data + flags the banner below.
            setRefetchError(true);
          }
        })
        .catch(() => {
          if (reqId === requestIdRef.current) setRefetchError(true);
        })
        .finally(() => {
          if (reqId === requestIdRef.current) setLoading(false);
        });
    },
    [campaignId],
  );

  useEffect(() => {
    fetchData(window);
  }, [fetchData, window]);

  // A re-click of the SAME window (possible after a failed toggle leaves the
  // charts on the prior series) must still retry — a bare setWindow would no-op.
  const handleWindowChange = useCallback(
    (next: DashboardWindow) => {
      if (next === window) {
        fetchData(next);
      } else {
        setWindow(next);
      }
    },
    [window, fetchData],
  );

  // Hide entirely until eligible. No loading skeleton — this is an additive
  // section and a non-eligible campaign should show nothing at all.
  if (!data || !data.eligible || !data.analytics) return null;

  const { hero, trends, creators, content } = data.analytics;

  const heroCards: HeroCardSpec[] = [
    {
      label: "Creators",
      value: fmtCompact(hero.totalCreators),
      icon: Users,
      accent: ACCENT.members,
      note: "on this campaign",
    },
    {
      label: "Videos",
      value: fmtCompact(hero.totalVideos),
      icon: Video,
      accent: ACCENT.videos,
      delta: hero.deltas.videos,
    },
    {
      label: "Views",
      value: fmtCompact(hero.totalViews),
      icon: Eye,
      accent: ACCENT.views,
      delta: hero.deltas.views,
    },
    {
      label: "Your earnings",
      value: fmtCurrency(hero.viewerEarnings),
      icon: Wallet,
      accent: ACCENT.earnings,
      note: "only visible to you",
    },
  ];

  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      className="chart-card overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="w-full px-5 py-4 border-b border-themed flex items-center gap-3"
        aria-expanded={!collapsed}
      >
        <span
          aria-hidden
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--link)]"
        >
          <BarChart3 className="w-[18px] h-[18px]" />
        </span>
        <div className="flex-1 text-left min-w-0">
          <h3 className="text-[15px] font-semibold tracking-tight text-themed">
            Campaign analytics
          </h3>
          <p className="text-xs text-themed-dim mt-0.5">
            How this campaign is performing across its{" "}
            {data.totalCreators === 1
              ? "creator"
              : `${data.totalCreators} creators`}
          </p>
        </div>
        <ChevronDown
          className={`w-4 h-4 text-themed-dim transition-transform ${
            collapsed ? "" : "rotate-180"
          }`}
        />
      </button>

      {!collapsed && (
        <div className="p-5 space-y-8">
          {/* Hero KPIs — the viewer's own earnings is the ONLY money here. */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {heroCards.map((card, i) => (
              <HeroCard key={card.label} card={card} index={i} />
            ))}
          </div>

          {/* Solo cohort: analytics still render — flag that peers are absent. */}
          {data.totalCreators <= 1 && (
            <p className="text-xs text-themed-dim italic">
              It&rsquo;s just you on this campaign so far. Peer comparisons
              appear as more creators join.
            </p>
          )}

          {/* Failed 30d/90d refetch over good data: keep the loaded charts and
              surface a small banner instead of wiping the section. */}
          {refetchError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] px-4 py-2.5 text-sm text-[var(--color-danger)]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                Couldn&rsquo;t update the trend window. Showing the last loaded
                data.
              </span>
            </div>
          )}

          {/* Money-free cohort bands (Trends · Creators · Content) — lazy
              recharts bundle; the 30d/90d toggle lives on the Trends heading. */}
          <CampaignAnalyticsCharts
            trends={trends}
            creators={creators}
            content={content}
            // Drive the toggle from the LOADED window so a failed refetch can't
            // highlight a range the charts aren't actually showing.
            window={trends.window}
            onWindowChange={handleWindowChange}
            isRefreshing={loading}
          />
        </div>
      )}
    </motion.div>
  );
}
