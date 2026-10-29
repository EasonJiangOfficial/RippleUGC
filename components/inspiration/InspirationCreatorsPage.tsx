"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Lock } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  CampaignInspirationPanel,
  useInspirationDeals,
  type InspirationDealList,
} from "./CampaignInspirationPanel";
import { PopularCreatorsSection } from "./PopularCreatorsSection";
import { TrendingFormatsSection } from "./TrendingFormatsSection";
import { TrendingNowSection } from "./TrendingNowSection";
import { AskPanel } from "./AskPanel";
import { TranscribeUrlPanel } from "./TranscribeUrlPanel";
import { NicheFilterChips, type NicheOption } from "./NicheFilterChips";
import { CampaignFilterSelect } from "@/components/dashboard/RangeControls";
import { useImpersonation } from "@/components/ImpersonationBanner";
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
   * (`inspirationAvailable` since 2026-09-03 — PRO / MAX / ADMIN / trial);
   * this is the AGENT tier, which stops at MAX. The two genuinely differ for a
   * PRO subscriber, who sees the whole library and the help bot inside it.
   *
   * ⬅️ THE COHORT THAT SPLITS THEM CHANGED. It used to be a paying LITE
   * subscriber (library yes, capped agent); LITE now has neither, so PRO is
   * the cohort these two fields disagree on.
   *
   * Derived from the SAME `/api/user/plan` payload this component already
   * fetches, through `rippleAgentAccess`, so the page never re-derives an
   * entitlement the server already computed (`inspirationAvailable` is
   * `isInspirationEligible`, `researchAgentAvailable` is
   * `isResearchAgentEligible`).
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
 *  1b. The standalone paste-a-link transcription tool.
 *  2. A single shared niche bar that scopes the three discovery sections.
 *  3. Discovery sections: Trending Now, Tracked Competitors, Popular
 *     Creators, Trending Formats — each with a distinct accent identity.
 *
 * FREE **and LITE** accounts see a greyed preview with an upgrade CTA (never
 * hidden, never redirected) — see `ProUpgradeGate` at the foot of this file for
 * why LITE joined that cohort on 2026-09-03.
 */
export function InspirationCreatorsPage({
  deepLinkVideoId = null,
}: {
  /** `?video=<id>` deep link — see lib/inspiration/deep-link.ts. */
  deepLinkVideoId?: string | null;
} = {}) {
  const [plan, setPlan] = useState<PlanState>({
    isPro: false,
    loaded: false,
    access: "help",
  });
  // Full niche taxonomy from the API (with per-section counts).
  const [niches, setNiches] = useState<NicheApiItem[]>([]);
  // Shared niche selection — drives all three discovery sections at once.
  const [selectedNiche, setSelectedNiche] = useState<string | null>(null);
  // Shared UGC deal filter (owner, 2026-10-28: *"for sorting videos on the
  // inspiration page, allow it to be per UGC deal. Same with the creators
  // section"*). A deal and a niche are two answers to one question, so
  // picking either clears the other (lib/inspiration/deal-scope.ts).
  const [pickedDeal, setPickedDeal] = useState<string | null>(null);
  // View-as: the three discovery routes answer for the SESSION user, so the
  // impersonated creator's deals cannot scope them. No select, no filter.
  const { readOnly } = useImpersonation();
  const selectedDeal = readOnly ? null : pickedDeal;
  // ONE fetch of the deal list, shared by this filter and the Tracked
  // competitors picker.
  const deals = useInspirationDeals(plan.isPro, !readOnly);

  // Fetch plan status to decide gating.
  //
  // ⚠️ 2026-09-03 — `inspirationAvailable`, AND NOTHING ELSE.
  //
  // Owner, verbatim: *"limit the inspiration page to pro and max plan no lite,
  // adjust the pricing cards throughout the interface to reflect this"* and
  // *"also adjust the gating"*. This page is the surface he named.
  //
  // ⬅️ IT READ `softwareFeaturesAvailable` FROM 2026-08-15 UNTIL TODAY, under
  // the opposite ruling (*"make sure the lite plan has the inspiration
  // library"*). That field still exists and still admits LITE — it now answers
  // for Drive batch import, AI Video Feedback, Discord/Slack auto-feedback and
  // view refreshes, which did NOT move. Reading it here would show a LITE
  // creator the full workspace in front of routes that now 403, which is the
  // "enabled button that 403s" bug this file's header already warns about,
  // pointing the other way.
  //
  // ⛔ AND NOT `proFeaturesAvailable` EITHER, even though the two agree today.
  // That field answers the PRO+ human-fulfilment question; this one is the
  // library's own gate and is the exact predicate `requireInspirationUser`
  // enforces server-side. See `INSPIRATION_PLANS` (lib/plan-entitlement.ts).
  //
  // A TRIAL IS INCLUDED (it resolves to MAX — owner, 2026-08-31: *"Trial gets
  // max feature set"*). `isMax` is still deliberately not read.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/user/plan")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const hasAccess = Boolean(data?.inspirationAvailable);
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
  const selectedDealName = selectedDeal
    ? ([...deals.options, ...deals.all].find((d) => d.id === selectedDeal)
        ?.name ?? null)
    : null;

  const selectDeal = (id: string | null) => {
    setPickedDeal(id);
    if (id) setSelectedNiche(null);
  };
  const selectNiche = (id: string | null) => {
    setSelectedNiche(id);
    setPickedDeal(null);
  };

  if (!plan.loaded) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label="Loading"
          size={28}
          className="text-themed-dim"
        />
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
          deepLinkVideoId={deepLinkVideoId}
          nicheChips={nicheChips}
          nicheNames={nicheNames}
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
          onSelectNiche={selectNiche}
          deals={deals}
          showDealFilter={!readOnly}
          selectedDeal={selectedDeal}
          selectedDealName={selectedDealName}
          onSelectDeal={selectDeal}
        />
      ) : (
        <ProUpgradeGate />
      )}
    </div>
  );
}

interface ProContentProps {
  access: RippleAgentAccess;
  deepLinkVideoId: string | null;
  nicheChips: NicheOption[];
  nicheNames: Record<string, string>;
  selectedNiche: string | null;
  selectedNicheName: string | null;
  onSelectNiche: (id: string | null) => void;
  deals: InspirationDealList;
  /** False under View-as (see `selectedDeal` in the page above). */
  showDealFilter: boolean;
  selectedDeal: string | null;
  selectedDealName: string | null;
  onSelectDeal: (id: string | null) => void;
}

/**
 * NicheFilterChips highlights "All" for a null niche. Under a deal no chip is
 * true ("All" would read as "no filter"), so it is handed an id no chip has;
 * clicking "All" then clears both filters.
 */
const NO_NICHE_CHIP = "__deal__";

/** The full Pro experience — hero console, shared niche bar, discovery feed. */
function ProContent({
  access,
  deepLinkVideoId,
  nicheChips,
  nicheNames,
  selectedNiche,
  selectedNicheName,
  onSelectNiche,
  deals,
  showDealFilter,
  selectedDeal,
  selectedDealName,
  onSelectDeal,
}: ProContentProps) {
  const dealFilter =
    showDealFilter && deals.options.length + deals.all.length > 0;
  // Two sections (owner, 2026-10-29: *"it should show all ugc deals on
  // ripple"*): the viewer's own deals, then every other live brand deal.
  const dealFilterOptions = useMemo(
    () => [
      ...deals.options.map((d) => ({ ...d, group: "Your UGC deals" })),
      ...deals.all.map((d) => ({ ...d, group: "All UGC deals on Ripple" })),
    ],
    [deals.options, deals.all],
  );
  return (
    <div className="space-y-12">
      {/* Hero — research console. Unconditional: every plan that reaches
          ProContent (PRO / MAX / ADMIN / active trial) gets the real AskPanel.
          The `isMax ? <AskPanel/> : <ResearchAgentMaxGate/>` fork that used to
          live here — and the locked plate it rendered — are gone; see the
          PlanState docblock at the top of this file. */}
      <AskPanel access={access} />

      {/* Standalone transcription tool. Sits BETWEEN the console and the niche
          bar on purpose: it takes a pasted URL, not a niche, so it is not part
          of the niche-scoped discovery zone below. Available to every Pro
          user, unlike the Max-only research console above. */}
      <TranscribeUrlPanel />

      {/* Discovery zone — one shared niche bar scopes every section below. */}
      <div className="space-y-10">
        {(nicheChips.length > 0 || dealFilter) && (
          // V2.1: an OPAQUE surface + a hairline, never a blurred plate. This
          // bar is sticky OVER the video-thumbnail feed, so an 80%-alpha fill
          // let the imagery through and dropped the chip labels/counts to
          // 2.7-4.3:1 (measured) against a bright frame. `backdrop-blur-xl`
          // only smeared the thumbnails, it did not restore contrast. An
          // opaque --surface fixes the backdrop, so every chip's contrast is
          // now a constant of the theme instead of a function of the video.
          <div className="sticky top-2 z-20 -mx-1 flex flex-col gap-2 rounded-2xl sm:flex-row sm:items-center sm:gap-3 border border-themed bg-[var(--surface)] px-3 py-2.5">
            {dealFilter && (
              <div className="min-w-0 shrink-0">
                <CampaignFilterSelect
                  options={dealFilterOptions}
                  value={selectedDeal ?? ""}
                  onChange={(id) => onSelectDeal(id || null)}
                  // Room for "Brand · Deal" beside the chips; the whole row
                  // on phones, where the bar stacks.
                  className="max-w-[18rem] max-sm:w-full max-sm:max-w-full"
                  labelClassName="max-sm:w-full"
                />
              </div>
            )}
            {nicheChips.length > 0 && (
              <div className="min-w-0 flex-1">
                <NicheFilterChips
                  label="Niche"
                  niches={nicheChips}
                  selectedId={selectedDeal ? NO_NICHE_CHIP : selectedNiche}
                  onSelect={onSelectNiche}
                />
              </div>
            )}
          </div>
        )}

        <TrendingNowSection
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
          selectedDeal={selectedDeal}
          selectedDealName={selectedDealName}
          deepLinkVideoId={deepLinkVideoId}
        />
        <CampaignInspirationPanel deals={deals} dealId={selectedDeal} />
        <PopularCreatorsSection
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
          selectedDeal={selectedDeal}
          selectedDealName={selectedDealName}
        />
        <TrendingFormatsSection
          selectedNiche={selectedNiche}
          selectedNicheName={selectedNicheName}
          selectedDeal={selectedDeal}
          selectedDealName={selectedDealName}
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

/**
 * Greyed-out preview + "Upgrade to Pro" CTA — the page's ONE refusal surface.
 *
 * ⚠️ ITS AUDIENCE CHANGED ON 2026-09-03 AND THE COMPONENT DID NOT. It used to
 * be read only by FREE (lapsed) accounts; a paying LITE subscriber now lands
 * here too (owner: *"limit the inspiration page to pro and max plan no lite"*).
 * That is deliberate reuse, not an oversight — this is the existing pattern for
 * a plan-refused page in this app (greyed preview + CTA, never a hidden nav row
 * and never a hard redirect), and inventing a second one for LITE would leave
 * two upsells to keep in step.
 *
 * ⛔ ITS COPY MAY NOT PROMISE THE RESEARCH AGENT. It said "The research agent,
 * live trend feed, competitor tracking..." until today, which was written when
 * PRO had the agent. PRO has not had it since 2026-08-31 (owner: *"allow the
 * new pro plan to have the inspiration page but don't allow them to have the
 * ripple agent"*), so an "Upgrade to Pro" button under that sentence sold a
 * feature the upgrade does not deliver — a 403 one purchase later.
 */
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
              The live trend feed, competitor tracking, and niche-curated
              creators and formats are part of Pro.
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
