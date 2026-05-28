"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Toggle } from "@/components/ui/Toggle";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import { PRICING } from "@/lib/pricing-display";
import { Check, X, Crown, Rocket, Sparkles, Timer } from "lucide-react";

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

  // Order: Free (left) · Pro (middle) · Max (right).
  const cards = [
    {
      key: "free" as const,
      label: "Free",
      price: null,
      accent: "text-themed-dim",
      accentBorder: "border-themed",
      btn: "border border-themed hover:bg-[var(--surface-hover)] !text-themed !bg-transparent",
      badge: "",
      icon: null,
      cta: "Downgrade to Free",
      onClick: chooseFree,
      tierCol: "free" as const,
      highlighted: false,
    },
    {
      key: "pro" as const,
      label: "Creator Pro",
      price: PRICING.pro,
      accent: "text-blue-500",
      accentBorder: "border-blue-500/30",
      btn: "bg-blue-600 hover:bg-blue-500",
      badge: "",
      icon: Crown,
      cta: "Downgrade to Pro",
      onClick: () => choosePaid("pro"),
      tierCol: "pro" as const,
      highlighted: false,
    },
    {
      key: "max" as const,
      label: "Ripple Max",
      price: PRICING.max,
      accent: "text-violet-400",
      accentBorder: "border-violet-500/50",
      btn: "bg-violet-600 hover:bg-violet-500 shadow-[0_0_20px_rgba(139,92,246,0.35)] hover:shadow-[0_0_28px_rgba(139,92,246,0.5)]",
      badge: "Your trial plan · Recommended",
      icon: Rocket,
      cta: "Keep Max",
      onClick: () => choosePaid("max"),
      tierCol: "max" as const,
      highlighted: true,
    },
  ];

  return (
    <div className="min-h-screen w-full flex flex-col items-center px-4 py-14">
      <div className="w-full max-w-5xl">

        {/* ── Hero header ────────────────────────────────────────── */}
        <motion.div
          className="text-center mb-10"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
        >
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400 text-xs font-semibold mb-5 tracking-wide">
            <Timer className="w-3.5 h-3.5" />
            Your 7-day free trial has ended
          </div>

          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold text-themed tracking-tight leading-tight">
            Choose your plan
          </h1>
          <p className="mt-3 text-base text-themed-muted max-w-md mx-auto leading-relaxed">
            You&apos;ve been on Max during your trial. Keep it, step down to Pro,
            or continue on Free.{" "}
            <span className="text-themed font-medium">No charge until you pick a paid plan.</span>
          </p>
        </motion.div>

        {/* ── Error banner ───────────────────────────────────────── */}
        {error && (
          <motion.div
            className="mb-6 rounded-xl bg-red-500/10 border border-red-500/20 px-4 py-3 text-sm text-red-600 dark:text-red-400 text-center"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
          >
            {error}
          </motion.div>
        )}

        {/* ── Billing toggle ─────────────────────────────────────── */}
        <div className="flex items-center justify-center gap-3 mb-8">
          <span className={`text-sm font-medium transition-colors ${interval === "monthly" ? "text-themed" : "text-themed-dim"}`}>
            Monthly
          </span>
          <Toggle
            checked={interval === "yearly"}
            onChange={(next) => setInterval(next ? "yearly" : "monthly")}
            ariaLabel="Toggle yearly billing"
            tone="blue"
          />
          <span className={`text-sm font-medium transition-colors ${interval === "yearly" ? "text-themed" : "text-themed-dim"}`}>
            Yearly
            <span className="ml-2 text-xs text-emerald-500 font-bold bg-emerald-500/10 px-2 py-0.5 rounded-full">
              Save up to 34%
            </span>
          </span>
        </div>

        {/* ── Three tier cards ────────────────────────────────────── */}
        <div className="grid gap-4 md:grid-cols-3 mb-12 items-start">
          {cards.map((c, i) => {
            const Icon = c.icon;
            return (
              <motion.div
                key={c.key}
                className="relative"
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: "easeOut", delay: i * 0.07 }}
              >
                {/* Recommended badge — floats above card */}
                {c.badge && (
                  <div className="absolute -top-4 inset-x-0 flex justify-center z-10">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold px-3.5 py-1.5 rounded-full bg-violet-600 text-white whitespace-nowrap shadow-lg shadow-violet-500/30">
                      <Sparkles className="w-3 h-3" />
                      {c.badge}
                    </span>
                  </div>
                )}

                {/* Card */}
                <div
                  className={[
                    "surface-card flex flex-col h-full",
                    c.highlighted
                      ? "border-2 border-violet-500/60 shadow-[0_0_40px_rgba(139,92,246,0.18)] pt-8 pb-6 px-6"
                      : `border ${c.accentBorder} p-6`,
                    c.badge ? "pt-8" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {/* Plan label + icon row */}
                  <div className="flex items-center gap-2 mb-4">
                    {Icon && (
                      <div
                        className={[
                          "w-7 h-7 rounded-lg flex items-center justify-center shrink-0",
                          c.key === "max"
                            ? "bg-violet-500/15"
                            : "bg-blue-500/15",
                        ].join(" ")}
                      >
                        <Icon
                          className={`w-4 h-4 ${c.accent}`}
                        />
                      </div>
                    )}
                    <span
                      className={`text-xs font-bold uppercase tracking-widest ${c.accent}`}
                    >
                      {c.label}
                    </span>
                  </div>

                  {/* Price */}
                  <div className="flex items-end gap-1.5 mb-1">
                    <span className="text-4xl font-black text-themed leading-none">
                      ${c.price
                        ? interval === "yearly"
                          ? c.price.yearlyMonthly
                          : c.price.monthly
                        : 0}
                    </span>
                    <span className="text-themed-muted text-sm mb-1">/month</span>
                  </div>

                  {/* Billing note */}
                  <p className="text-xs mb-4 min-h-[18px]">
                    {c.price ? (
                      interval === "yearly" ? (
                        <span className="text-emerald-500 font-medium">
                          ${c.price.yearlyTotal}/year &middot; Cancel anytime.
                        </span>
                      ) : (
                        <span className="text-themed-muted">Billed monthly. Cancel anytime.</span>
                      )
                    ) : (
                      <span className="text-themed-dim">Essentials only. No inspiration or research agent.</span>
                    )}
                  </p>

                  {/* Earnings badge */}
                  {c.key !== "free" && (
                    <PlanEarningsBadge
                      plan={c.key}
                      variant="themed"
                      className="mb-5"
                    />
                  )}

                  {/* CTA button */}
                  <button
                    onClick={c.onClick}
                    disabled={action !== null}
                    className={[
                      "mt-auto w-full py-3 rounded-xl text-sm font-bold text-white",
                      "disabled:opacity-60 transition-all duration-200",
                      "flex items-center justify-center gap-2",
                      c.btn,
                    ].join(" ")}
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
                </div>
              </motion.div>
            );
          })}
        </div>

        {/* ── Feature comparison table ────────────────────────────── */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut", delay: 0.25 }}
        >
          <GlassCard className="p-0 overflow-hidden">
            {/* Table header */}
            <div className="grid grid-cols-[2fr_1fr_1fr_1fr]">
              {/* Feature column header */}
              <div className="px-5 py-4 border-b border-themed">
                <span className="text-xs font-bold uppercase tracking-widest text-themed-dim">
                  Compare plans
                </span>
              </div>

              {/* Free column header */}
              <div className="px-3 py-4 border-b border-themed text-center">
                <div className="flex flex-col items-center gap-1.5">
                  <span className="text-xs font-bold text-themed-muted">Free</span>
                  <div className="w-8 h-0.5 rounded-full bg-[var(--glass-border)]" />
                </div>
              </div>

              {/* Pro column header */}
              <div className="px-3 py-4 border-b border-themed text-center bg-blue-500/[0.04]">
                <div className="flex flex-col items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 dark:text-blue-400">
                    <Crown className="w-3 h-3" />
                    Pro
                  </span>
                  <div className="w-8 h-0.5 rounded-full bg-blue-500/50" />
                </div>
              </div>

              {/* Max column header */}
              <div className="px-3 py-4 border-b border-themed text-center bg-violet-500/[0.05]">
                <div className="flex flex-col items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-violet-600 dark:text-violet-400">
                    <Rocket className="w-3 h-3" />
                    Max
                  </span>
                  <div className="w-8 h-0.5 rounded-full bg-violet-500/60" />
                </div>
              </div>

              {/* Feature rows */}
              {PLAN_FEATURES.map((feature, i) => (
                <FeatureRow
                  key={feature.name}
                  feature={feature}
                  last={i === PLAN_FEATURES.length - 1}
                  odd={i % 2 === 1}
                />
              ))}
            </div>
          </GlassCard>
        </motion.div>

        <p className="text-center text-xs text-themed-dim mt-6">
          You can upgrade or downgrade anytime from Settings.
        </p>
      </div>
    </div>
  );
}

function Cell({
  value,
  tone,
  last,
  odd,
}: {
  value: string | boolean;
  tone: "" | "blue" | "violet";
  last: boolean;
  odd: boolean;
}) {
  const border = last ? "" : "border-b border-themed";
  const bg =
    tone === "blue"
      ? odd
        ? "bg-blue-500/[0.06]"
        : "bg-blue-500/[0.03]"
      : tone === "violet"
      ? odd
        ? "bg-violet-500/[0.07]"
        : "bg-violet-500/[0.04]"
      : odd
      ? "bg-[var(--surface-secondary)]"
      : "";
  const checkColor =
    tone === "blue"
      ? "text-blue-500"
      : tone === "violet"
      ? "text-violet-500"
      : "text-themed-dim";
  return (
    <div
      className={`px-3 py-3.5 flex items-center justify-center text-center ${bg} ${border}`}
    >
      {value === false ? (
        <X className="w-4 h-4 text-red-400/50 shrink-0" />
      ) : value === true ? (
        <Check className={`w-4 h-4 shrink-0 ${checkColor}`} />
      ) : (
        <span className="text-xs text-themed font-medium leading-tight">{value}</span>
      )}
    </div>
  );
}

function FeatureRow({
  feature,
  last,
  odd,
}: {
  feature: PlanFeature;
  last: boolean;
  odd: boolean;
}) {
  const border = last ? "" : "border-b border-themed";
  const rowBg = odd ? "bg-[var(--surface-secondary)]" : "";
  return (
    <>
      <div
        className={`px-5 py-3.5 text-sm text-themed-muted ${border} ${rowBg}`}
      >
        {feature.name}
      </div>
      <Cell value={feature.free} tone="" last={last} odd={odd} />
      <Cell value={feature.pro} tone="blue" last={last} odd={odd} />
      <Cell value={feature.max} tone="violet" last={last} odd={odd} />
    </>
  );
}
