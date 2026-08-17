"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Toggle } from "@/components/ui/Toggle";
import { Check, Crown, Sparkles, ChevronLeft, X, Rocket } from "lucide-react";
import Link from "next/link";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import { PRICING, UGC_VIDEO_RATE, vidsForPrice } from "@/lib/pricing-display";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";

type Interval = "monthly" | "yearly";
type Tier = "PRO" | "MAX";

/** Render the value for a tier as a feature-row line, or null to omit. */
function tierValue(f: PlanFeature, tier: "free" | "pro" | "max"): string | null {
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
    key: "pro" | "max";
    label: string;
    badge: string;
    badgeIcon: typeof Sparkles;
    accent: string; // tailwind text color
    btn: string; // tailwind bg
    highlighted: boolean;
  }> = [
    {
      tier: "PRO",
      key: "pro",
      label: "Creator Pro",
      badge: "Most Popular",
      badgeIcon: Sparkles,
      accent: "text-[var(--link)]",
      btn: "bg-[var(--accent-fill)] hover:bg-[var(--color-primary-hover)]",
      highlighted: true,
    },
    {
      tier: "MAX",
      key: "max",
      label: "Ripple Max",
      badge: "Power Creator",
      badgeIcon: Rocket,
      accent: "text-[var(--link)]",
      btn: "bg-[var(--accent-fill)] hover:bg-[var(--color-primary-hover)]",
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
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)] text-xs font-semibold">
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
            <span className="ml-1.5 text-xs text-[var(--color-success)] font-semibold">
              Save up to 29%
            </span>
          </span>
        </div>

        {/* Tier cards — Pro + Max side by side */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 max-w-3xl mx-auto">
          {cards.map((c) => {
            const price = PRICING[c.key];
            const BadgeIcon = c.badgeIcon;
            return (
              <GlassCard
                key={c.tier}
                glowColor={c.highlighted ? "primary" : undefined}
                className={`p-7 relative flex flex-col ${
                  c.highlighted ? "border-[color-mix(in_srgb,var(--link)_30%,transparent)]" : "border-[color-mix(in_srgb,var(--link)_20%,transparent)]"
                }`}
              >
                <div className="absolute -top-3.5 left-1/2 -translate-x-1/2">
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-bold px-4 py-1.5 rounded-full text-[var(--accent-fill-label)] whitespace-nowrap ${
                      c.highlighted ? "bg-[var(--accent-fill)]" : "bg-[var(--accent-fill)]"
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
                    ${interval === "yearly" ? price.yearlyMonthly : price.monthly}/mo — the price of{" "}
                    {vidsForPrice(interval === "yearly" ? price.yearlyMonthly : price.monthly)} UGC videos at ${UGC_VIDEO_RATE} each
                  </p>
                  {interval === "yearly" ? (
                    <p className="text-sm text-[var(--color-success)] mt-1">
                      ${price.yearlyTotal}/year billed annually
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
                          <X className="w-4 h-4 text-[var(--color-danger)]/50 shrink-0" />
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
                  className={`w-full py-3.5 rounded-xl text-sm font-semibold text-[var(--danger-fill-label)] disabled:opacity-60 transition-all flex items-center justify-center gap-2 ${c.btn}`}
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

        {/* Free fallback note */}
        <p className="text-center text-xs text-themed-dim mt-6 max-w-lg mx-auto">
          No subscription after your trial? You drop to the Free plan:{" "}
          {PLAN_FEATURES.filter((f) => f.free !== false)
            .slice(1, 4)
            .map((f) => (typeof f.free === "string" ? f.free : f.name))
            .join(" · ")}
          . No inspiration page or research agent.
        </p>
      </div>
    </div>
  );
}
