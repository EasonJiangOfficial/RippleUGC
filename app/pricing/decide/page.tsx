"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Toggle } from "@/components/ui/Toggle";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import { PRICING, UGC_VIDEO_RATE, vidsForPrice } from "@/lib/pricing-display";
import { Check, X, Crown, Rocket, Timer } from "lucide-react";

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
      label: "Pro",
      price: PRICING.pro,
      accent: "text-[var(--link)]",
      accentBorder: "border-[color-mix(in_srgb,var(--link)_30%,transparent)]",
      btn: "bg-[var(--accent-fill)] hover:bg-[var(--color-primary-hover)]",
      badge: "",
      icon: Crown,
      cta: "Downgrade to Pro",
      onClick: () => choosePaid("pro"),
      tierCol: "pro" as const,
      highlighted: false,
    },
    {
      key: "max" as const,
      label: "Max",
      price: PRICING.max,
      accent: "text-[var(--link)]",
      accentBorder: "border-[var(--link)]/50",
      btn: "bg-[var(--accent-fill)] hover:bg-[var(--color-primary-hover)]",
      badge: "Your trial plan · Recommended",
      icon: Rocket,
      cta: "Keep Max",
      onClick: () => choosePaid("max"),
      tierCol: "max" as const,
      highlighted: true,
    },
  ];

  const CARD_TAGLINE: Record<"free" | "pro" | "max", string> = {
    free: "Essentials only: no inspiration or research agent.",
    pro: "For creators scaling real output.",
    max: "Maximum reach & the AI research agent.",
  };
  const CARD_HIGHLIGHTS: Record<"free" | "pro" | "max", string[]> = {
    free: ["1 campaign", "3 posts / day", "Manual upload only"],
    pro: ["3 campaigns", "10 posts / day", "Video inspiration scraper"],
    max: ["AI Video Feedback", "40 posts / day", "Free portfolio website"],
  };

  return (
    <div className="min-h-screen w-full flex flex-col items-center px-4 py-14">
      <div className="w-full max-w-6xl">

        {/* ── Hero header ────────────────────────────────────────── */}
        <motion.div
          className="text-center mb-10"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
        >
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] border border-[var(--color-warning)]/25 text-[var(--color-warning)] text-xs font-semibold mb-5 tracking-wide">
            <Timer className="w-3.5 h-3.5" />
            Your 7-day free trial has ended
          </div>

          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-themed tracking-tight leading-tight">
            Choose your <span className="font-display italic font-normal text-shimmer">plan</span>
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
            className="mb-6 rounded-xl bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] px-4 py-3 text-sm text-[var(--color-danger)] text-center"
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
            <span className="ml-2 text-xs text-[var(--color-success)] font-bold bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] px-2 py-0.5 rounded-full">
              Save up to 29%
            </span>
          </span>
        </div>

        {/* ── Tier cards (Free / Pro / Max) ──────────────────────────── */}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mb-6 items-start">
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
                  <div className="absolute -top-3.5 inset-x-0 flex justify-center z-10">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wide px-4 py-1.5 rounded-full bg-[var(--accent-fill)] text-[var(--accent-fill-label)] whitespace-nowrap shadow-lg shadow-[color-mix(in_srgb,var(--link)_30%,transparent)]/30">
                      <Rocket className="w-3 h-3" />
                      {c.badge}
                    </span>
                  </div>
                )}

                {/* Card — mirrors the landing pricing card */}
                <div
                  className={[
                    "surface-card rounded-3xl flex flex-col h-full p-8 lg:p-6 xl:p-8",
                    c.highlighted
                      ? "border-2 border-[color-mix(in_srgb,var(--link)_60%,transparent)]"
                      : `border ${c.accentBorder}`,
                  ].join(" ")}
                >
                  {/* Plan name */}
                  <h3
                    className={`text-2xl font-bold leading-none ${
                      c.key === "free" ? "text-themed" : c.accent
                    }`}
                  >
                    {c.label}
                  </h3>
                  <p className="text-sm text-themed-dim mt-2 mb-6">
                    {CARD_TAGLINE[c.tierCol]}
                  </p>

                  {/* Price — framed in UGC videos, math below */}
                  {c.price ? (
                    <>
                      <div className="flex items-baseline">
                        <span className="text-5xl xl:text-6xl font-extrabold text-themed leading-none tracking-tight">
                          {vidsForPrice(interval === "yearly" ? c.price.yearlyMonthly : c.price.monthly)}
                        </span>
                        <span className="ml-2 text-lg font-bold text-themed">
                          UGC videos<span className="text-sm font-medium text-themed-dim"> /mo</span>
                        </span>
                      </div>
                      <p className="text-sm text-themed-dim mt-2">
                        ${interval === "yearly" ? c.price.yearlyMonthly : c.price.monthly}/mo — the price of{" "}
                        {vidsForPrice(interval === "yearly" ? c.price.yearlyMonthly : c.price.monthly)} UGC videos at ${UGC_VIDEO_RATE} each
                      </p>
                      {interval === "yearly" ? (
                        <p className="text-sm text-[var(--color-success)] mt-1">
                          ${c.price.yearlyTotal}/year billed annually
                        </p>
                      ) : (
                        <p className="text-sm text-themed-dim mt-1">
                          Billed monthly. Cancel anytime.
                        </p>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="flex items-baseline">
                        <span className="text-6xl lg:text-5xl xl:text-6xl font-extrabold text-themed leading-none tracking-tight">
                          $0
                        </span>
                        <span className="text-themed-muted text-sm ml-2">/forever</span>
                      </div>
                      <p className="text-sm text-themed-dim mt-2">
                        Free forever after your trial.
                      </p>
                    </>
                  )}

                  {/* Earnings — same potential-income badge as landing */}
                  {c.key !== "free" ? (
                    <PlanEarningsBadge
                      plan={c.key}
                      variant="themed"
                      className="mt-3"
                    />
                  ) : (
                    <div className="mt-3 h-5" />
                  )}

                  {/* Highlight features (full comparison in the table below) */}
                  <ul className="flex flex-col gap-3 text-sm text-themed-muted mt-8 mb-8">
                    {CARD_HIGHLIGHTS[c.tierCol].map((item) => (
                      <li key={item} className="flex items-center gap-2.5">
                        <Check
                          className={`w-4 h-4 shrink-0 ${
                            c.key === "free" ? "text-themed-dim" : c.accent
                          }`}
                        />
                        {item}
                      </li>
                    ))}
                  </ul>

                  {/* CTA button */}
                  <button
                    onClick={c.onClick}
                    disabled={action !== null}
                    className={[
                      "mt-auto w-full py-3.5 rounded-xl text-sm font-bold text-[var(--accent-fill-label)]",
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
              <div className="px-3 py-4 border-b border-themed text-center bg-[var(--accent-fill)]/[0.04]">
                <div className="flex flex-col items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-[var(--link)]">
                    <Crown className="w-3 h-3" />
                    Pro
                  </span>
                  <div className="w-8 h-0.5 rounded-full bg-[color-mix(in_srgb,var(--link)_5%,transparent)]0" />
                </div>
              </div>

              {/* Max column header */}
              <div className="px-3 py-4 border-b border-themed text-center bg-[var(--accent-fill)]/[0.05]">
                <div className="flex flex-col items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-[var(--link)]">
                    <Rocket className="w-3 h-3" />
                    Max
                  </span>
                  <div className="w-8 h-0.5 rounded-full bg-[var(--accent-fill)]/60" />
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
  tone: "" | "blue";
  last: boolean;
  odd: boolean;
}) {
  const border = last ? "" : "border-b border-themed";
  const bg =
    tone === "blue"
      ? odd
        ? "bg-[var(--accent-fill)]/[0.06]"
        : "bg-[var(--accent-fill)]/[0.03]"
      : odd
      ? "bg-[var(--surface-secondary)]"
      : "";
  const checkColor = tone === "blue" ? "text-[var(--link)]" : "text-themed-dim";
  return (
    <div
      className={`px-3 py-3.5 flex items-center justify-center text-center ${bg} ${border}`}
    >
      {value === false ? (
        <X className="w-4 h-4 text-[var(--color-danger)]/50 shrink-0" />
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
      <Cell value={feature.max} tone="blue" last={last} odd={odd} />
    </>
  );
}
