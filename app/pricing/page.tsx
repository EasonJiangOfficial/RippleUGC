"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Toggle } from "@/components/ui/Toggle";
import { Check, Crown, Sparkles, ChevronLeft, X, Rocket } from "lucide-react";
import Link from "next/link";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import {
  PRICING,
  UGC_VIDEO_RATE,
  vidsForPrice,
  formatPrice,
  ANNUAL_MONTHS_FREE,
  type SoldTier,
} from "@/lib/pricing-display";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";

type Interval = "monthly" | "yearly";
/** Upper-case tier ids, as `/api/stripe/checkout` expects them. */
type Tier = "LITE" | "PRO" | "MAX";

/** Render the value for a tier as a feature-row line, or null to omit. */
function tierValue(f: PlanFeature, tier: SoldTier): string | null {
  const v = f[tier];
  if (v === false) return null;
  if (v === true) return f.name;
  return `${f.name}: ${v}`;
}

export default function PricingPage() {
  const router = useRouter();
  const [interval, setInterval] = useState<Interval>("yearly");
  const [loading, setLoading] = useState<Tier | null>(null);

  const handleUpgrade = async (tier: Tier) => {
    setLoading(tier);
    try {
      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier, interval }),
      });
      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else if (data.error === "Already subscribed") {
        router.push("/dashboard");
      } else {
        alert(data.error || "Could not start checkout");
      }
    } catch {
      alert("Could not start checkout");
    } finally {
      setLoading(null);
    }
  };

  const cards: Array<{
    tier: Tier;
    key: SoldTier;
    label: string;
    badge: string;
    badgeIcon: typeof Sparkles;
    accent: string; // tailwind text color
    btn: string; // tailwind bg
    highlighted: boolean;
  }> = [
    {
      tier: "LITE",
      key: "lite",
      label: "Ripple Lite",
      badge: "Entry",
      badgeIcon: Sparkles,
      accent: "text-themed-muted",
      btn: "bg-blue-600 hover:bg-blue-500",
      highlighted: false,
    },
    {
      tier: "PRO",
      key: "pro",
      label: "Creator Pro",
      badge: "Most Popular",
      badgeIcon: Sparkles,
      accent: "text-blue-500",
      btn: "bg-blue-600 hover:bg-blue-500",
      highlighted: true,
    },
    {
      tier: "MAX",
      key: "max",
      label: "Ripple Max",
      badge: "Power Creator",
      badgeIcon: Rocket,
      accent: "text-blue-500",
      btn: "bg-blue-600 hover:bg-blue-500",
      highlighted: false,
    },
  ];

  return (
    <div className="min-h-[80vh] flex flex-col items-center animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="w-full max-w-4xl px-4 py-8">
        <Link
          href="/settings"
          className="inline-flex items-center gap-1.5 text-sm text-themed-dim hover:text-themed-muted transition-colors mb-8"
        >
          <ChevronLeft className="w-4 h-4" />
          Settings
        </Link>

        <div className="text-center mb-8">
          <div className="flex flex-wrap items-center justify-center gap-2 mb-4">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs font-semibold">
              <Sparkles className="w-3 h-3" />
              7-day free trial: full Max access, no card required
            </div>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-themed">
            Pick your plan
          </h1>
          <p className="mt-2 text-themed-muted">
            Start free on Max for 7 days. Cancel anytime.
          </p>
        </div>

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mb-8">
          <span
            className={`text-sm font-medium transition-colors ${
              interval === "monthly" ? "text-themed" : "text-themed-dim"
            }`}
          >
            Monthly
          </span>
          <Toggle
            checked={interval === "yearly"}
            onChange={(next) => setInterval(next ? "yearly" : "monthly")}
            ariaLabel="Toggle yearly billing"
            tone="blue"
          />
          <span
            className={`text-sm font-medium transition-colors ${
              interval === "yearly" ? "text-themed" : "text-themed-dim"
            }`}
          >
            Yearly
            <span className="ml-1.5 text-xs text-emerald-500 font-semibold">
              {ANNUAL_MONTHS_FREE} months free
            </span>
          </span>
        </div>

        {/* Tier cards — Lite + Pro + Max */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {cards.map((c) => {
            const price = PRICING[c.key];
            const BadgeIcon = c.badgeIcon;
            return (
              <GlassCard
                key={c.tier}
                glowColor={c.highlighted ? "primary" : undefined}
                className={`p-7 relative flex flex-col ${
                  c.highlighted ? "border-blue-500/30" : "border-blue-500/20"
                }`}
              >
                <div className="absolute -top-3.5 left-1/2 -translate-x-1/2">
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-bold px-4 py-1.5 rounded-full text-white whitespace-nowrap ${
                      c.highlighted ? "bg-blue-600" : "bg-blue-500"
                    }`}
                  >
                    <BadgeIcon className="w-3 h-3" />
                    {c.badge}
                  </span>
                </div>

                <div className="mb-5">
                  <p className={`text-xs font-semibold uppercase tracking-widest mb-2 ${c.accent}`}>
                    {c.label}
                  </p>
                  <div className="flex items-end gap-1">
                    <span className="text-4xl font-extrabold text-themed">
                      {vidsForPrice(interval === "yearly" ? price.yearlyMonthly : price.monthly)}
                    </span>
                    <span className="text-themed mb-0.5 text-lg font-bold">
                      UGC videos<span className="text-sm font-medium text-themed-dim"> /mo</span>
                    </span>
                  </div>
                  <p className="text-sm text-themed-dim mt-1">
                    ${formatPrice(interval === "yearly" ? price.yearlyMonthly : price.monthly)}/mo — the price of{" "}
                    {vidsForPrice(interval === "yearly" ? price.yearlyMonthly : price.monthly)} UGC videos at ${UGC_VIDEO_RATE} each
                  </p>
                  {interval === "yearly" ? (
                    <p className="text-sm text-emerald-500 mt-1">
                      ${price.yearlyTotal.toLocaleString("en-US")}/year billed annually
                    </p>
                  ) : (
                    <p className="text-sm text-themed-dim mt-1">Billed monthly</p>
                  )}
                  <PlanEarningsBadge plan={c.key} variant="themed" className="mt-3" />
                </div>

                <ul className="flex flex-col gap-2.5 text-sm text-themed-muted mb-7 flex-1">
                  {PLAN_FEATURES.map((f) => {
                    const line = tierValue(f, c.key);
                    if (!line) {
                      return (
                        <li
                          key={f.name}
                          className="flex items-center gap-2.5 text-themed-dim/70"
                        >
                          <X className="w-4 h-4 text-red-400/50 shrink-0" />
                          <span className="line-through decoration-themed-dim/40">
                            {f.name}
                          </span>
                        </li>
                      );
                    }
                    return (
                      <li key={f.name} className="flex items-center gap-2.5">
                        <Check className={`w-4 h-4 shrink-0 ${c.accent}`} />
                        {line}
                      </li>
                    );
                  })}
                </ul>

                <button
                  onClick={() => handleUpgrade(c.tier)}
                  disabled={loading !== null}
                  className={`w-full py-3.5 rounded-xl text-sm font-semibold text-white disabled:opacity-60 transition-all flex items-center justify-center gap-2 ${c.btn}`}
                >
                  {loading === c.tier ? (
                    <>
                      <Spinner size="sm" />
                      Redirecting...
                    </>
                  ) : (
                    <>
                      {c.highlighted ? (
                        <Crown className="w-4 h-4" />
                      ) : (
                        <Rocket className="w-4 h-4" />
                      )}
                      Get {c.label}
                    </>
                  )}
                </button>
              </GlassCard>
            );
          })}
        </div>

        {/* No-subscription note.
            This used to describe the Free PLAN and list what it included. FREE
            is no longer a plan — it is the internal state for "no active
            subscription" (spec Q17), and it grants no access. Describing it as
            a tier with features would advertise something we do not sell and
            do not deliver. */}
        <p className="text-center text-xs text-themed-dim mt-6 max-w-lg mx-auto">
          No subscription after your trial? Your account and data are kept, but
          scheduling and posting are paused until you pick a plan.
        </p>
      </div>
    </div>
  );
}
