"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Sparkles, Lock, Loader2 } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { CampaignInspirationPanel } from "./CampaignInspirationPanel";
import { PopularCreatorsSection } from "./PopularCreatorsSection";
import { TrendingFormatsSection } from "./TrendingFormatsSection";
import { TrendingNowSection } from "./TrendingNowSection";
import { AskPanel } from "./AskPanel";
import type { NicheOption } from "./NicheFilterChips";

interface PlanState {
  isPro: boolean;
  loaded: boolean;
}

interface NicheApiItem {
  id: string;
  name: string;
  popularCreatorCount: number;
  trendingFormatCount: number;
}

/**
 * Inspiration Creators page — Pro-gated. Free users see a greyed preview with
 * an upgrade CTA (never hidden). Pro users see all three sections.
 */
export function InspirationCreatorsPage() {
  const [plan, setPlan] = useState<PlanState>({ isPro: false, loaded: false });
  const [popularNiches, setPopularNiches] = useState<NicheOption[]>([]);
  const [formatNiches, setFormatNiches] = useState<NicheOption[]>([]);
  // All niches — the Trending Now feed is niche-wide, not scoped to popular/format counts.
  const [allNiches, setAllNiches] = useState<NicheOption[]>([]);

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
        setPlan({ isPro: hasAccess, loaded: true });
      })
      .catch(() => {
        if (!cancelled) setPlan({ isPro: false, loaded: true });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Pro users: load niche taxonomy for the filter chips.
  useEffect(() => {
    if (!plan.isPro) return;
    let cancelled = false;
    fetch("/api/inspiration/niches")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.niches) return;
        const niches: NicheApiItem[] = data.niches;
        setAllNiches(
          niches.map((n) => ({
            id: n.id,
            name: n.name,
            count: n.popularCreatorCount + n.trendingFormatCount,
          })),
        );
        setPopularNiches(
          niches
            .filter((n) => n.popularCreatorCount > 0)
            .map((n) => ({
              id: n.id,
              name: n.name,
              count: n.popularCreatorCount,
            })),
        );
        setFormatNiches(
          niches
            .filter((n) => n.trendingFormatCount > 0)
            .map((n) => ({
              id: n.id,
              name: n.name,
              count: n.trendingFormatCount,
            })),
        );
      })
      .catch(() => {
        /* niche chips are optional — fail silently */
      });
    return () => {
      cancelled = true;
    };
  }, [plan.isPro]);

  if (!plan.loaded) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="w-7 h-7 animate-spin text-themed/40" />
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-10">
      {/* Page header */}
      <header className="space-y-2">
        <div className="flex items-center gap-2">
          <Sparkles className="w-6 h-6 text-amber-400" />
          <h1 className="text-2xl font-bold text-themed">
            Inspiration Creators
          </h1>
        </div>
        <p className="text-sm text-themed/60 max-w-2xl">
          Your AI UGC research desk — ask the research agent, watch what&apos;s
          trending right now, track competitors, and study popular creators and
          formats by niche.
        </p>
      </header>

      {plan.isPro ? (
        <div className="space-y-12">
          <AskPanel />
          <TrendingNowSection niches={allNiches} />
          <CampaignInspirationPanel />
          <PopularCreatorsSection niches={popularNiches} />
          <TrendingFormatsSection niches={formatNiches} />
        </div>
      ) : (
        <ProUpgradeGate />
      )}
    </div>
  );
}

/** Greyed-out preview + upgrade CTA shown to free users. */
function ProUpgradeGate() {
  return (
    <div className="relative">
      {/* Greyed preview behind the gate */}
      <div
        aria-hidden
        className="space-y-10 opacity-40 pointer-events-none select-none blur-[2px]"
      >
        <section className="space-y-3">
          <div className="h-6 w-56 rounded surface-secondary" />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-44 rounded-xl surface-card" />
            ))}
          </div>
        </section>
        <section className="space-y-3">
          <div className="h-6 w-48 rounded surface-secondary" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {[0, 1].map((i) => (
              <div key={i} className="h-52 rounded-xl surface-card" />
            ))}
          </div>
        </section>
      </div>

      {/* Upgrade CTA overlay */}
      <div className="absolute inset-0 flex items-center justify-center">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 24 }}
        >
          <GlassCard variant="glass" className="max-w-md text-center !p-8">
            <div className="w-12 h-12 mx-auto rounded-full bg-amber-400/15 flex items-center justify-center mb-4">
              <Lock className="w-6 h-6 text-amber-400" />
            </div>
            <h2 className="text-lg font-semibold text-themed">
              Inspiration Creators is a Pro feature
            </h2>
            <p className="text-sm text-themed/60 mt-2">
              Unlock competitor tracking, niche-curated popular creators, and
              trending content formats with example videos.
            </p>
            <Link
              href="/pricing"
              className="inline-flex items-center justify-center mt-5 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
            >
              Upgrade to Pro
            </Link>
          </GlassCard>
        </motion.div>
      </div>
    </div>
  );
}
