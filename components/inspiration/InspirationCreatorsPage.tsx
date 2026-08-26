"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Lock } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { CampaignInspirationPanel } from "./CampaignInspirationPanel";
import { PopularCreatorsSection } from "./PopularCreatorsSection";
import { TrendingFormatsSection } from "./TrendingFormatsSection";
import { TrendingNowSection } from "./TrendingNowSection";
import { AskPanel } from "./AskPanel";
import { NicheFilterChips, type NicheOption } from "./NicheFilterChips";
import {
  rippleAgentAccess,
  type RippleAgentAccess,
} from "@/lib/agent/ripple-agent-route";

/**
 * ⚠️ THERE IS NO `isMax` HERE ANY MORE (2026-08).
 *
 * The Ask research console used to be gated on `isMax` while everything else on
 * this page was gated on `isPro`, so a PRO creator saw a locked "Research agent
 * is a Max feature" plate. The owner has since directed that PRO and MAX carry
 * the SAME feature access, and both tiers currently bill at the same legacy
 * $49/mo, so the whole page is now one decision.
 *
 * This is the CLIENT half of a pair. Its server twin is
 * app/api/inspiration/ask(/[id])/route.ts, which moved from `requireMaxUser` to
 * the Pro-tier guard in the same commit (and to `requireSoftwareFeatureUser` on
 * 2026-08-15, when LITE gained the library). Re-introducing a Max-only branch here
 * without moving that route (or vice versa) is the "enabled button that 403s"
 * bug this repo has already shipped once.
 *
 * ⚠️ 2026-08-14 — READS `proFeaturesAvailable`, NOT `isPro || trial.isTrialing`.
 * That OR used to treat a trial-funded account as Pro because `isPro` is a TIER
 * membership boolean (a trial resolves to MAX). The server gate moved to
 * `isProTierFeatureEligible` (lib/plan-entitlement.ts), which additionally
 * excludes a trial-funded account — the research agent was never one of the
 * trial's three promised capabilities (auto-posting/auto-warmup/auto-editing).
 * `proFeaturesAvailable` (GET /api/user/plan, lib/plan.ts getPlanStatus) is that
 * SAME predicate, computed once server-side — this page must not re-derive it.
 */
interface PlanState {
  isPro: boolean;
  loaded: boolean;
  /**
   * Which Ripple agent this creator gets. `isPro` above is the LIBRARY gate
   * (software features, LITE included) and stays exactly as it was; this is
   * the AGENT tier, and the two genuinely differ for a paying LITE
   * subscriber — who sees the whole library and a limited agent inside it.
   *
   * Derived from the SAME `/api/user/plan` payload this component already
   * fetches, through `rippleAgentAccess`, so the page never re-derives an
   * entitlement the server already computed (`proFeaturesAvailable` is
   * `isProTierFeatureEligible`, `softwareFeaturesAvailable` is
   * `isSoftwareFeatureEligible`).
   */
  access: RippleAgentAccess;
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
  const [plan, setPlan] = useState<PlanState>({
    isPro: false,
    loaded: false,
    access: "help",
  });
  // Full niche taxonomy from the API (with per-section counts).
  const [niches, setNiches] = useState<NicheApiItem[]>([]);
  // Shared niche selection — drives all three discovery sections at once.
  const [selectedNiche, setSelectedNiche] = useState<string | null>(null);

  // Fetch plan status to decide gating.
  //
  // ⚠️ 2026-08-15 — `softwareFeaturesAvailable`, NOT `proFeaturesAvailable`.
  // The owner named this page first: *"make sure the lite plan has the
  // inspiration library"*. Every /api/inspiration/* route moved to
  // `requireSoftwareFeatureUser` in the same commit, so reading the PRO field
  // here would show a paying LITE creator a greyed upgrade wall in front of a
  // library the server serves them.
  //
  // The trial exclusion is UNCHANGED: `isSoftwareFeatureEligible` is the
  // server's own answer and still EXCLUDES a trial-funded account (the research
  // agent is not one of the trial's three capabilities), while a genuinely
  // paying LITE/PRO/MAX/ADMIN account is included. `isMax` is deliberately NOT
  // read: nothing on this page is Max-only.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/user/plan")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const hasAccess = Boolean(data?.softwareFeaturesAvailable);
        setPlan({
          isPro: hasAccess,
          loaded: true,
          access: rippleAgentAccess(data ?? {}),
        });
      })
      .catch(() => {
        if (!cancelled) setPlan({ isPro: false, loaded: true, access: "help" });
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
      {/* Page header — owner, 2026-08: "make the inspiration section more
          simple, remove the subtext and mini text above the title". Both the
          "Research desk" eyebrow (with its compass) and the paragraph under
          the title are gone; the title alone carries the page. */}
      <header>
        <h1 className="text-2xl font-medium tracking-[-0.018em] text-themed sm:text-3xl">
          Find your next winning idea
        </h1>
      </header>

      {plan.isPro ? (
        <ProContent
          access={plan.access}
          nicheChips={nicheChips}
          nicheNames={nicheNames}
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
          onSelectNiche={setSelectedNiche}
        />
      ) : (
        <ProUpgradeGate />
      )}
    </div>
  );
}

interface ProContentProps {
  access: RippleAgentAccess;
  nicheChips: NicheOption[];
  nicheNames: Record<string, string>;
  selectedNiche: string | null;
  selectedNicheName: string | null;
  onSelectNiche: (id: string | null) => void;
}

/** The full Pro experience — hero console, shared niche bar, discovery feed. */
function ProContent({
  access,
  nicheChips,
  nicheNames,
  selectedNiche,
  selectedNicheName,
  onSelectNiche,
}: ProContentProps) {
  return (
    <div className="space-y-12">
      {/* Hero — research console. Unconditional: every plan that reaches
          ProContent (PRO / MAX / ADMIN / active trial) gets the real AskPanel.
          The `isMax ? <AskPanel/> : <ResearchAgentMaxGate/>` fork that used to
          live here — and the locked plate it rendered — are gone; see the
          PlanState docblock at the top of this file. */}
      <AskPanel access={access} />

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

/*
 * `ResearchAgentMaxGate` LIVED HERE AND IS DELETED (2026-08).
 *
 * It was the locked "Research agent is a Max feature / Upgrade to Max" plate
 * rendered to PRO creators. PRO and MAX now have identical feature access
 * (owner directive; both tiers bill at the same legacy $49/mo), so every plan
 * that reaches `ProContent` gets the real `AskPanel` and this plate had no
 * remaining caller. Deleted rather than left orphaned so nobody re-wires it.
 *
 * The FREE gate below is a different component and is unchanged — free users
 * still see a greyed preview and an "Upgrade to Pro" CTA. This widening moved
 * the PRO/MAX boundary only; it did not move the FREE/paid boundary.
 *
 * Its only raw palette class (`bg-blue-500`, the accent dot beside "Research
 * console") went with it, which is why this file came OFF the
 * `NOT_YET_CONVERTED` allowlist in __tests__/design/no-hardcoded-palette.ts.
 */
function ResearchAgentMaxGate() {
  return (
    <section aria-labelledby="ask-heading-locked">
      <div className="relative overflow-hidden rounded-2xl border border-themed surface-card">
        <div className="relative p-6 sm:p-7">
          <div className="flex items-start gap-3.5">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-themed bg-[var(--surface-hover)]">
              <Lock
                className="h-4 w-4 text-[var(--text-muted)]"
                aria-hidden
              />
            </span>
            <div className="space-y-1">
              <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-[var(--text-faint)]">
                <span
                  className="h-1 w-1 rounded-full bg-[var(--text-faint)]"
                  aria-hidden
                />
                Research console
              </p>
              <h2
                id="ask-heading-locked"
                className="text-lg font-medium leading-tight tracking-[-0.012em] text-themed"
              >
                Research agent is a Max feature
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
              className="inline-flex items-center justify-center rounded-xl bg-[var(--color-primary)] px-5 py-2.5 text-sm font-semibold text-[var(--color-primary-foreground)] transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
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
            <div className="mx-auto mb-4 flex h-10 w-10 items-center justify-center rounded-md border border-themed bg-[var(--surface-hover)]">
              <Lock className="h-4 w-4 text-[var(--text-muted)]" />
            </div>
            <h2 className="text-lg font-medium tracking-[-0.012em] text-themed">
              Unlock the research desk
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-themed-muted">
              The research agent, live trend feed, competitor tracking, and
              niche-curated creators and formats are part of Pro.
            </p>
            <Link
              href="/pricing"
              className="mt-5 inline-flex items-center justify-center rounded-md bg-[var(--color-primary)] px-4 py-2 text-[13px] font-medium text-[var(--color-primary-foreground)] transition-colors hover:bg-[var(--color-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
            >
              Upgrade to Pro
            </Link>
          </GlassCard>
        </motion.div>
      </div>
    </div>
  );
}
