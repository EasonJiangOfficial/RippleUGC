"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Toggle } from "@/components/ui/Toggle";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import {
  PRICING,
  UGC_VIDEO_RATE,
  vidsForPrice,
  formatPrice,
  ANNUAL_MONTHS_FREE,
  PLAN_CARD_TAGLINES,
  PLAN_CARD_HIGHLIGHTS,
  type SoldTier,
} from "@/lib/pricing-display";
import { Check, X, Crown, Rocket, Sparkles, Timer } from "lucide-react";

type Interval = "monthly" | "yearly";
type Action = SoldTier | "free" | null;

/**
 * Forced pricing decision page (post-trial).
 *
 * Trial users are on MAX during the trial. When it ends they must choose:
 * Keep Max (checkout), step down to Pro or Lite (checkout), or DECLINE.
 * The card is never charged until they pick a paid tier. TrialGate routes
 * expired-trial users here and blocks the rest of the app until they decide.
 *
 * ═══ THE ZERO-PRICE CARD IS GONE (owner, 2026-07-31) ═══════════════════════
 * This page used to render the unpaid tier as a full pricing card with a zero
 * price and a "forever" qualifier. That tier is no longer a product — it is the
 * internal terminal state for "no active subscription" (spec Q17) — so the
 * three CARDS are now the three SOLD tiers (Lite / Pro / Max), matching
 * `SOLD_TIERS`. A guard test asserts the old literals appear nowhere in this
 * file, comments included, which is why this note avoids quoting them.
 *
 * Declining is still possible and still hits `/api/pricing/decision/free`; it
 * is a plain-text link under the cards rather than a card, because a card is a
 * sales surface, and a zero-price card would re-advertise the tier we stopped
 * selling.
 * Removing the exit entirely was not an option — it would trap a user who does
 * not want to pay behind a gate that blocks the whole app.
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
      setError(data?.error || "Could not save your choice. Please try again.");
    } catch {
      setError("Could not save your choice. Please try again.");
    } finally {
      setAction(null);
    }
  }, [router]);

  const choosePaid = useCallback(
    async (tier: SoldTier) => {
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

  // Order: Lite (left) · Pro (middle) · Max (right) — ascending, matching
  // SOLD_TIERS. Every card is a real checkout; the decline path is the link
  // rendered under the grid, not a card.
  const cards = [
    {
      key: "lite" as const,
      label: "Lite",
      price: PRICING.lite,
      accent: "text-themed-muted",
      accentBorder: "border-themed",
      btn: "bg-blue-600 hover:bg-blue-500",
      badge: "",
      icon: Sparkles,
      cta: "Continue with Lite",
      onClick: () => choosePaid("lite"),
      highlighted: false,
    },
    {
      key: "pro" as const,
      label: "Pro",
      price: PRICING.pro,
      accent: "text-blue-500",
      accentBorder: "border-blue-500/30",
      btn: "bg-blue-600 hover:bg-blue-500",
      badge: "",
      icon: Crown,
      cta: "Continue with Pro",
      onClick: () => choosePaid("pro"),
      highlighted: false,
    },
    {
      key: "max" as const,
      label: "Max",
      price: PRICING.max,
      accent: "text-blue-500",
      accentBorder: "border-blue-500/50",
      btn: "bg-blue-600 hover:bg-blue-500",
      badge: "Your trial plan · Recommended",
      icon: Rocket,
      cta: "Keep Max",
      onClick: () => choosePaid("max"),
      highlighted: true,
    },
  ] satisfies ReadonlyArray<{ key: SoldTier; [k: string]: unknown }>;

  // Taglines/highlights come from lib/pricing-display so this page, the landing
  // cards and the in-app pricing page can never describe the same tier three
  // different ways — they used to be hand-copied here and had already drifted
  // (Max's highlights listed a portfolio website the landing page did not).
  const CARD_TAGLINE = PLAN_CARD_TAGLINES;
  const CARD_HIGHLIGHTS = PLAN_CARD_HIGHLIGHTS;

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
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400 text-xs font-semibold mb-5 tracking-wide">
            <Timer className="w-3.5 h-3.5" />
            Your 7-day free trial has ended
          </div>

          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-themed tracking-tight leading-tight">
            Choose your <span className="font-display italic font-normal text-shimmer">plan</span>
          </h1>
          <p className="mt-3 text-base text-themed-muted max-w-md mx-auto leading-relaxed">
            You&apos;ve been on Max during your trial. Keep it, or step down to
            Pro or Lite.{" "}
            <span className="text-themed font-medium">No charge until you pick a plan.</span>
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
              {ANNUAL_MONTHS_FREE} months free
            </span>
          </span>
        </div>

        {/* ── Tier cards (Free / Pro / Max) ──────────────────────────── */}
        {/* items-STRETCH, not items-start: the cards' taglines wrap to
            different heights (Lite's is two lines), and with `items-start` each
            card sized to its own content, so the `mt-auto` CTA buttons landed
            at three different vertical positions. Stretching equalises the row
            height and lets mt-auto do its job. */}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mb-6 items-stretch">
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
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wide px-4 py-1.5 rounded-full bg-blue-600 text-white whitespace-nowrap shadow-lg shadow-blue-500/30">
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
                      ? "border-2 border-blue-500/60"
                      : `border ${c.accentBorder}`,
                  ].join(" ")}
                >
                  {/* Plan name */}
                  <h3 className={`text-2xl font-bold leading-none ${c.accent}`}>
                    {c.label}
                  </h3>
                  <p className="text-sm text-themed-dim mt-2 mb-6">
                    {CARD_TAGLINE[c.key]}
                  </p>

                  {/* Price — framed in UGC videos, math below */}
                  <div className="flex items-baseline">
                    <span className="text-5xl xl:text-6xl font-extrabold text-themed leading-none tracking-tight">
                      {vidsForPrice(interval === "yearly" ? c.price.yearlyMonthly : c.price.monthly)}
                    </span>
                    <span className="ml-2 text-lg font-bold text-themed">
                      UGC videos<span className="text-sm font-medium text-themed-dim"> /mo</span>
                    </span>
                  </div>
                  <p className="text-sm text-themed-dim mt-2">
                    ${formatPrice(interval === "yearly" ? c.price.yearlyMonthly : c.price.monthly)}/mo — the price of{" "}
                    {vidsForPrice(interval === "yearly" ? c.price.yearlyMonthly : c.price.monthly)} UGC videos at ${UGC_VIDEO_RATE} each
                  </p>
                  {interval === "yearly" ? (
                    <p className="text-sm text-emerald-500 mt-1">
                      ${c.price.yearlyTotal.toLocaleString("en-US")}/year billed annually
                    </p>
                  ) : (
                    <p className="text-sm text-themed-dim mt-1">
                      Billed monthly. Cancel anytime.
                    </p>
                  )}

                  {/* Earnings — same potential-income badge as landing */}
                  <PlanEarningsBadge
                    plan={c.key}
                    variant="themed"
                    className="mt-3"
                  />

                  {/* Highlight features (full comparison in the table below) */}
                  <ul className="flex flex-col gap-3 text-sm text-themed-muted mt-8 mb-8">
                    {CARD_HIGHLIGHTS[c.key].map((item) => (
                      <li key={item} className="flex items-center gap-2.5">
                        <Check className={`w-4 h-4 shrink-0 ${c.accent}`} />
                        {item}
                      </li>
                    ))}
                  </ul>

                  {/* CTA button */}
                  <button
                    onClick={c.onClick}
                    disabled={action !== null}
                    className={[
                      "mt-auto w-full py-3.5 rounded-xl text-sm font-bold text-white",
                      "disabled:opacity-60 transition-all duration-200",
                      "flex items-center justify-center gap-2",
                      c.btn,
                    ].join(" ")}
                  >
                    {action === c.key ? (
                      <>
                        <Spinner size="sm" />
                        Redirecting...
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

        {/* ── Decline ─────────────────────────────────────────────────
            The exit for "I don't want a paid plan". Deliberately a text
            link, not a fourth card: a card is a sales surface, and FREE is
            no longer sold (owner, 2026-07-31). It must still EXIST, though —
            TrialGate blocks the whole app until a decision is recorded, so
            removing it would trap a non-paying user with no way out. */}
        <div className="text-center mb-8">
          <button
            onClick={chooseFree}
            disabled={action !== null}
            className="inline-flex items-center justify-center gap-2 text-sm text-themed-dim hover:text-themed-muted underline underline-offset-4 disabled:opacity-60 transition-colors"
          >
            {action === "free" ? (
              <>
                <Spinner size="sm" />
                Saving your choice...
              </>
            ) : (
              "No thanks — I don't want a plan right now"
            )}
          </button>
          <p className="text-xs text-themed-dim mt-2">
            Your account stays, but scheduling and posting are paused until you
            pick a plan.
          </p>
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

              {/* Lite column header */}
              <div className="px-3 py-4 border-b border-themed text-center">
                <div className="flex flex-col items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-themed-muted">
                    <Sparkles className="w-3 h-3" />
                    Lite
                  </span>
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
              <div className="px-3 py-4 border-b border-themed text-center bg-blue-500/[0.05]">
                <div className="flex flex-col items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 dark:text-blue-400">
                    <Rocket className="w-3 h-3" />
                    Max
                  </span>
                  <div className="w-8 h-0.5 rounded-full bg-blue-500/60" />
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
        ? "bg-blue-500/[0.06]"
        : "bg-blue-500/[0.03]"
      : odd
      ? "bg-[var(--surface-secondary)]"
      : "";
  const checkColor = tone === "blue" ? "text-blue-500" : "text-themed-dim";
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
      <Cell value={feature.lite} tone="" last={last} odd={odd} />
      <Cell value={feature.pro} tone="blue" last={last} odd={odd} />
      <Cell value={feature.max} tone="blue" last={last} odd={odd} />
    </>
  );
}
