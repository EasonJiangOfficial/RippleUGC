"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Toggle } from "@/components/ui/Toggle";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import { PRICING } from "@/lib/pricing-display";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import { Check, X, Crown, Rocket, Sparkles } from "lucide-react";

type Interval = "monthly" | "yearly";
type Action = "free" | "pro" | "max" | null;

/**
 * Forced pricing decision page (post-trial).
 *
 * Trial users are on MAX during the trial. When it ends they must choose:
 * Keep Max (checkout), Downgrade to Pro (checkout), or Downgrade to Free.
 * The card is never charged until they pick a paid tier. TrialGate routes
 * expired-trial users here and blocks the rest of the app until they decide.
 */
export default function PricingDecidePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [interval, setInterval] = useState<Interval>("yearly");
  const [action, setAction] = useState<Action>(null);
  const [error, setError] = useState<string | null>(null);

  const confirming = searchParams.get("status") === "success";

  useEffect(() => {
    if (!confirming) return;
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 15;
    const poll = async () => {
      attempts += 1;
      try {
        const res = await fetch("/api/user/plan", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (!data?.needsDecision) {
            if (!cancelled) router.replace("/dashboard?upgraded=true");
            return;
          }
        }
      } catch {
        /* retry */
      }
      if (cancelled) return;
      if (attempts >= maxAttempts) {
        router.replace("/dashboard?upgraded=true");
        return;
      }
      window.setTimeout(poll, 2000);
    };
    poll();
    return () => {
      cancelled = true;
    };
  }, [confirming, router]);

  const chooseFree = useCallback(async () => {
    setError(null);
    setAction("free");
    try {
      const res = await fetch("/api/pricing/decision/free", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        router.replace("/dashboard");
        return;
      }
      setError(data?.error || "Could not switch to Free. Please try again.");
    } catch {
      setError("Could not switch to Free. Please try again.");
    } finally {
      setAction(null);
    }
  }, [router]);

  const choosePaid = useCallback(
    async (tier: "pro" | "max") => {
      setError(null);
      setAction(tier);
      try {
        const res = await fetch(`/api/pricing/decision/${tier}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ interval }),
        });
        const data = await res.json().catch(() => ({}));
        if (data?.url) {
          window.location.href = data.url;
          return;
        }
        if (data?.error === "Already subscribed") {
          router.replace("/dashboard");
          return;
        }
        setError(data?.error || "Could not start checkout. Please try again.");
        setAction(null);
      } catch {
        setError("Could not start checkout. Please try again.");
        setAction(null);
      }
    },
    [interval, router],
  );

  if (confirming) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-4">
        <Spinner size="lg" />
        <p className="text-themed-muted text-sm">Confirming your subscription...</p>
      </div>
    );
  }

  // Order: Pro (left) · Free (middle) · Max (right).
  const cards = [
    {
      key: "pro" as const,
      label: "Creator Pro",
      price: PRICING.pro,
      accent: "text-blue-500",
      btn: "bg-blue-600 hover:bg-blue-500",
      border: "border-blue-500/30",
      glow: undefined,
      badge: "",
      icon: Crown,
      cta: "Downgrade to Pro",
      onClick: () => choosePaid("pro"),
      tierCol: "pro" as const,
    },
    {
      key: "free" as const,
      label: "Free",
      price: null,
      accent: "text-themed-dim",
      btn: "border border-themed hover:bg-[var(--surface-hover)] !text-themed !bg-transparent",
      border: "border-themed",
      glow: undefined,
      badge: "",
      icon: null,
      cta: "Downgrade to Free",
      onClick: chooseFree,
      tierCol: "free" as const,
    },
    {
      key: "max" as const,
      label: "Ripple Max",
      price: PRICING.max,
      accent: "text-violet-500",
      btn: "bg-violet-600 hover:bg-violet-500",
      border: "border-violet-500/40",
      glow: "primary" as const,
      badge: "Your trial plan",
      icon: Rocket,
      cta: "Keep Max",
      onClick: () => choosePaid("max"),
      tierCol: "max" as const,
    },
  ];

  return (
    <div className="min-h-screen w-full flex flex-col items-center px-4 py-12">
      <div className="w-full max-w-4xl">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400 text-xs font-semibold mb-4">
            <Sparkles className="w-3 h-3" />
            Your 7-day free trial has ended
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-themed">
            Choose how you want to continue
          </h1>
          <p className="mt-2 text-themed-muted">
            You&apos;ve been on Max during your trial. Keep it, step down to Pro,
            or continue on Free. No charge until you pick a paid plan.
          </p>
        </div>

        {error && (
          <div className="mb-6 rounded-xl bg-red-500/10 border border-red-500/20 px-4 py-3 text-sm text-red-600 dark:text-red-400 text-center">
            {error}
          </div>
        )}

        {/* Billing toggle (applies to Pro + Max) */}
        <div className="flex items-center justify-center gap-3 mb-6">
          <span className={`text-sm font-medium ${interval === "monthly" ? "text-themed" : "text-themed-dim"}`}>
            Monthly
          </span>
          <Toggle
            checked={interval === "yearly"}
            onChange={(next) => setInterval(next ? "yearly" : "monthly")}
            ariaLabel="Toggle yearly billing"
            tone="blue"
          />
          <span className={`text-sm font-medium ${interval === "yearly" ? "text-themed" : "text-themed-dim"}`}>
            Yearly
            <span className="ml-1.5 text-xs text-emerald-500 font-semibold">Save 20%</span>
          </span>
        </div>

        {/* Three tier cards */}
        <div className="grid gap-4 md:grid-cols-3 mb-10">
          {cards.map((c) => {
            const Icon = c.icon;
            return (
              <GlassCard
                key={c.key}
                glowColor={c.glow}
                className={`p-6 flex flex-col relative ${c.border}`}
              >
                {c.badge && (
                  <div className="absolute -top-3.5 left-1/2 -translate-x-1/2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-full bg-violet-600 text-white whitespace-nowrap">
                      <Sparkles className="w-3 h-3" />
                      {c.badge}
                    </span>
                  </div>
                )}
                <p className={`text-xs font-semibold uppercase tracking-widest mb-1 ${c.accent}`}>
                  {c.label}
                </p>
                <div className="flex items-end gap-1 mb-1">
                  <span className="text-3xl font-extrabold text-themed">
                    ${c.price ? (interval === "yearly" ? c.price.yearlyMonthly : c.price.monthly) : 0}
                  </span>
                  <span className="text-themed-muted mb-1 text-sm">/month</span>
                </div>
                <p className="text-xs mb-5 min-h-[16px]">
                  {c.price ? (
                    interval === "yearly" ? (
                      <span className="text-emerald-500">
                        ${c.price.yearlyTotal}/year. Cancel anytime.
                      </span>
                    ) : (
                      <span className="text-themed-muted">Billed monthly. Cancel anytime.</span>
                    )
                  ) : (
                    <span className="text-themed-dim">Essentials only. No inspiration or research agent.</span>
                  )}
                </p>
                {c.key !== "free" && (
                  <PlanEarningsBadge
                    plan={c.key}
                    variant="themed"
                    className="mb-5"
                  />
                )}
                <button
                  onClick={c.onClick}
                  disabled={action !== null}
                  className={`mt-auto w-full py-3 rounded-xl text-sm font-semibold text-white disabled:opacity-60 transition-colors flex items-center justify-center gap-2 ${c.btn}`}
                >
                  {action === c.key ? (
                    <>
                      <Spinner size="sm" />
                      {c.key === "free" ? "Switching..." : "Redirecting..."}
                    </>
                  ) : (
                    <>
                      {Icon && <Icon className="w-4 h-4" />}
                      {c.cta}
                    </>
                  )}
                </button>
              </GlassCard>
            );
          })}
        </div>

        {/* Comparison table — balanced columns: feature gets ~40%, each tier ~20% */}
        <GlassCard className="p-0 overflow-hidden">
          <div className="grid grid-cols-[1.7fr_1fr_1fr_1fr] text-sm">
            <div className="px-4 py-3 border-b border-themed">
              <span className="text-xs font-semibold uppercase tracking-widest text-themed-dim">
                Compare plans
              </span>
            </div>
            <div className="px-2 py-3 border-b border-themed text-center">
              <span className="text-xs font-bold text-themed-muted">Free</span>
            </div>
            <div className="px-2 py-3 border-b border-themed text-center bg-blue-500/5">
              <span className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 dark:text-blue-400">
                <Crown className="w-3 h-3" /> Pro
              </span>
            </div>
            <div className="px-2 py-3 border-b border-themed text-center bg-violet-500/5">
              <span className="inline-flex items-center gap-1 text-xs font-bold text-violet-600 dark:text-violet-400">
                <Rocket className="w-3 h-3" /> Max
              </span>
            </div>
            {PLAN_FEATURES.map((feature, i) => (
              <FeatureRow
                key={feature.name}
                feature={feature}
                last={i === PLAN_FEATURES.length - 1}
              />
            ))}
          </div>
        </GlassCard>

        <p className="text-center text-xs text-themed-dim mt-6">
          You can upgrade or downgrade later from Settings.
        </p>
      </div>
    </div>
  );
}

function Cell({
  value,
  tone,
  last,
}: {
  value: string | boolean;
  tone: "" | "blue" | "violet";
  last: boolean;
}) {
  const border = last ? "" : "border-b border-themed";
  const bg = tone === "blue" ? "bg-blue-500/5" : tone === "violet" ? "bg-violet-500/5" : "";
  const checkColor =
    tone === "blue" ? "text-blue-500" : tone === "violet" ? "text-violet-500" : "text-themed-dim";
  return (
    <div className={`px-2 py-3 flex items-center justify-center text-center ${bg} ${border}`}>
      {value === false ? (
        <X className="w-4 h-4 text-red-400/60 shrink-0" />
      ) : value === true ? (
        <Check className={`w-4 h-4 shrink-0 ${checkColor}`} />
      ) : (
        <span className="text-xs text-themed font-medium">{value}</span>
      )}
    </div>
  );
}

function FeatureRow({ feature, last }: { feature: PlanFeature; last: boolean }) {
  const border = last ? "" : "border-b border-themed";
  return (
    <>
      <div className={`px-4 py-3 text-themed-muted ${border}`}>{feature.name}</div>
      <Cell value={feature.free} tone="" last={last} />
      <Cell value={feature.pro} tone="blue" last={last} />
      <Cell value={feature.max} tone="violet" last={last} />
    </>
  );
}
