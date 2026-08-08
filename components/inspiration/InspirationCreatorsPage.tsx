"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Compass, Lock } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { CampaignInspirationPanel } from "./CampaignInspirationPanel";
import { PopularCreatorsSection } from "./PopularCreatorsSection";
import { TrendingFormatsSection } from "./TrendingFormatsSection";
import { TrendingNowSection } from "./TrendingNowSection";
import { AskPanel } from "./AskPanel";
import { NicheFilterChips, type NicheOption } from "./NicheFilterChips";

interface PlanState {
  isPro: boolean;
  isMax: boolean;
  loaded: boolean;
}

interface NicheApiItem {
  id: string;
  name: string;
  popularCreatorCount: number;
  trendingFormatCount: number;
}

/**
 * Inspiration Creators page — Pro-gated content research workspace.
 *
 * Layout hierarchy:
 *  1. Page header + the Ask research console (hero).
 *  2. A single shared niche bar that scopes the three discovery sections.
 *  3. Discovery sections: Trending Now, Tracked Competitors, Popular
 *     Creators, Trending Formats — each with a distinct accent identity.
 *
 * Free users see a greyed preview with an upgrade CTA (never hidden).
 */
export function InspirationCreatorsPage() {
  const [plan, setPlan] = useState<PlanState>({ isPro: false, isMax: false, loaded: false });
  // Full niche taxonomy from the API (with per-section counts).
  const [niches, setNiches] = useState<NicheApiItem[]>([]);
  // Shared niche selection — drives all three discovery sections at once.
  const [selectedNiche, setSelectedNiche] = useState<string | null>(null);

  // Fetch plan status to decide gating. Active trial users have full Pro
  // access (server-side `requireProUser` allows them), so the client gate must
  // treat `trial.isTrialing` as Pro too — `isPro` alone is only PRO/ADMIN.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/user/plan")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const hasAccess = Boolean(data?.isPro || data?.trial?.isTrialing);
        const hasMaxAccess = Boolean(data?.isMax);
        setPlan({ isPro: hasAccess, isMax: hasMaxAccess, loaded: true });
      })
      .catch(() => {
        if (!cancelled) setPlan({ isPro: false, isMax: false, loaded: true });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Pro users: load niche taxonomy for the shared niche bar.
  useEffect(() => {
    if (!plan.isPro) return;
    let cancelled = false;
    fetch("/api/inspiration/niches")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.niches) return;
        setNiches(data.niches as NicheApiItem[]);
      })
      .catch(() => {
        /* niche chips are optional — fail silently */
      });
    return () => {
      cancelled = true;
    };
  }, [plan.isPro]);

  // Chips for the shared niche bar. The number badge next to each pill is the
  // sum of two server-aggregated counts:
  //   - popularCreatorCount: admin-curated PublicCreators tagged to this niche
  //   - trendingFormatCount: distinct published TrendingFormats tagged to this
  //                          niche with kind=CURRENT. The public /api/inspiration
  //                          /niches route returns the CURRENT-only count under
  //                          this field name (EXPERIMENTAL tags are intentionally
  //                          excluded from the pill badge — see
  //                          lib/inspiration/niches.ts:listNiches).
  // The "All" pill (prepended client-side in NicheFilterChips) intentionally
  // shows no count.
  const nicheChips: NicheOption[] = useMemo(
    () =>
      niches.map((n) => ({
        id: n.id,
        name: n.name,
        count: n.popularCreatorCount + n.trendingFormatCount,
      })),
    [niches],
  );

  // id → name lookup for labelling niche tags inside format cards.
  const nicheNames: Record<string, string> = useMemo(() => {
    const map: Record<string, string> = {};
    for (const n of niches) map[n.id] = n.name;
    return map;
  }, [niches]);

  const selectedNicheName = selectedNiche
    ? (nicheNames[selectedNiche] ?? null)
    : null;

  if (!plan.loaded) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={28} className="text-themed-dim" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-10 px-4 py-8 sm:px-6">
      {/* Page header */}
      <header className="space-y-2">
        <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-themed-dim">
          <Compass className="h-4 w-4 text-[var(--color-primary)]" />
          Research desk
        </p>
        <h1 className="text-2xl font-bold text-themed sm:text-3xl">
          Find your next{" "}
          <span className="font-display text-[1.1em] font-normal italic text-[var(--color-primary)]">
            winning
          </span>{" "}
          idea
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-themed-muted">
          Ask the research agent, watch what is trending right now, track
          competitors, and study the creators and formats winning in your niche.
        </p>
      </header>

      {plan.isPro ? (
        <ProContent
          nicheChips={nicheChips}
          nicheNames={nicheNames}
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
          onSelectNiche={setSelectedNiche}
          isMax={plan.isMax}
        />
      ) : (
        <ProUpgradeGate />
      )}
    </div>
  );
}

interface ProContentProps {
  nicheChips: NicheOption[];
  nicheNames: Record<string, string>;
  selectedNiche: string | null;
  selectedNicheName: string | null;
  onSelectNiche: (id: string | null) => void;
  isMax: boolean;
}

/** The full Pro experience — hero console, shared niche bar, discovery feed. */
function ProContent({
  nicheChips,
  nicheNames,
  selectedNiche,
  selectedNicheName,
  onSelectNiche,
  isMax,
}: ProContentProps) {
  return (
    <div className="space-y-12">
      {/* Hero — research console (Max-only; Pro users see a locked preview) */}
      {isMax ? <AskPanel /> : <ResearchAgentMaxGate />}

      {/* Discovery zone — one shared niche bar scopes every section below. */}
      <div className="space-y-10">
        {nicheChips.length > 0 && (
          // V2.1: an OPAQUE surface + a hairline, never a blurred plate. This
          // bar is sticky OVER the video-thumbnail feed, so an 80%-alpha fill
          // let the imagery through and dropped the chip labels/counts to
          // 2.7-4.3:1 (measured) against a bright frame. `backdrop-blur-xl`
          // only smeared the thumbnails, it did not restore contrast. An
          // opaque --surface fixes the backdrop, so every chip's contrast is
          // now a constant of the theme instead of a function of the video.
          <div className="sticky top-2 z-20 -mx-1 rounded-2xl border border-themed bg-[var(--surface)] px-3 py-2.5">
            <NicheFilterChips
              label="Niche"
              niches={nicheChips}
              selectedId={selectedNiche}
              onSelect={onSelectNiche}
            />
          </div>
        )}

        <TrendingNowSection
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
        />
        <CampaignInspirationPanel />
        <PopularCreatorsSection
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
        />
        <TrendingFormatsSection
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
          nicheNames={nicheNames}
        />
      </div>
    </div>
  );
}

/**
 * Locked research-agent panel shown to PRO users (Max-only feature).
 * Matches the AskPanel's visual footprint so the layout doesn't jump when
 * a user upgrades.
 */
function ResearchAgentMaxGate() {
  return (
    <section aria-labelledby="ask-heading-locked">
      <div className="relative overflow-hidden rounded-2xl border border-themed surface-card">
        <div className="relative p-6 sm:p-7">
          <div className="flex items-start gap-3.5">
            <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]">
              <Lock
                className="h-5 w-5 text-[var(--color-primary)]"
                aria-hidden
              />
            </span>
            <div className="space-y-1">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-primary)]">
                <span
                  className="h-1.5 w-1.5 rounded-full bg-blue-500"
                  aria-hidden
                />
                Research console
              </p>
              <h2
                id="ask-heading-locked"
                className="text-xl font-semibold leading-tight text-themed"
              >
                Research agent is a{" "}
                <span className="font-display italic font-normal text-[1.08em]">
                  Max
                </span>{" "}
                feature
              </h2>
              <p className="max-w-xl text-sm leading-relaxed text-themed-muted">
                Ask the AI research agent anything. It answers grounded in
                real trending videos, creators, and formats with cited sources.
                Available on the Max plan.
              </p>
            </div>
          </div>

          {/* Greyed-out composer mock */}
          <div
            aria-hidden
            className="pointer-events-none mt-5 select-none opacity-40"
          >
            <div className="flex items-center gap-2 rounded-xl border border-themed surface-secondary px-2.5 py-2">
              <div className="ml-1 h-4 w-4 rounded-full bg-themed-dim" />
              <div className="flex-1 h-5 rounded bg-themed-dim/30" />
              <div className="h-9 w-9 rounded-lg bg-themed-dim/30" />
            </div>
          </div>

          <div className="mt-5">
            <Link
              href="/pricing"
              className="inline-flex items-center justify-center rounded-xl bg-[var(--color-primary)] px-5 py-2.5 text-sm font-semibold text-[var(--color-primary-foreground)] transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
            >
              Upgrade to Max
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Greyed-out preview + upgrade CTA shown to free users. */
function ProUpgradeGate() {
  return (
    <div className="relative">
      {/* Greyed preview behind the gate */}
      <div
        aria-hidden
        className="pointer-events-none select-none space-y-10 opacity-40 blur-[2px]"
      >
        <div className="h-56 rounded-2xl surface-card" />
        <section className="space-y-3">
          <div className="h-6 w-56 rounded surface-secondary" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="aspect-[9/16] rounded-xl surface-card" />
            ))}
          </div>
        </section>
        <section className="space-y-3">
          <div className="h-6 w-48 rounded surface-secondary" />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {[0, 1].map((i) => (
              <div key={i} className="h-52 rounded-xl surface-card" />
            ))}
          </div>
        </section>
      </div>

      {/* Upgrade CTA overlay */}
      <div className="absolute inset-0 flex items-start justify-center pt-16">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 24 }}
        >
          <GlassCard variant="glass" className="max-w-md text-center !p-8">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]">
              <Lock className="h-6 w-6 text-[var(--color-primary)]" />
            </div>
            <h2 className="text-lg font-semibold text-themed">
              Unlock the{" "}
              <span className="font-display font-normal italic text-[var(--color-primary)]">
                research
              </span>{" "}
              desk
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-themed-muted">
              The research agent, live trend feed, competitor tracking, and
              niche-curated creators and formats are part of Pro.
            </p>
            <Link
              href="/pricing"
              className="mt-5 inline-flex items-center justify-center rounded-xl bg-[var(--color-primary)] px-5 py-2.5 text-sm font-semibold text-[var(--color-primary-foreground)] transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
            >
              Upgrade to Pro
            </Link>
          </GlassCard>
        </motion.div>
      </div>
    </div>
  );
}
