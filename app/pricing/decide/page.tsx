"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { PLAN_FEATURES } from "@/lib/plan-features";
import { Check, X, Crown, Sparkles, ArrowRight } from "lucide-react";
import { motion } from "framer-motion";

type Interval = "monthly" | "yearly";
type Action = "free" | "pro" | null;

const MONTHLY_PRICE = 30;
const YEARLY_MONTHLY = 20;
const YEARLY_TOTAL = 240;

/**
 * Forced pricing decision page.
 *
 * Shown when a user's 7-day trial has ended and they have not yet chosen a
 * plan. The trial is never auto-downgraded and the card is never charged —
 * the user must explicitly pick Free or Pro here. The app gate
 * (TrialGate in AppLayout) routes expired-trial users here and blocks the
 * rest of the app until a choice is made.
 */
export default function PricingDecidePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [interval, setInterval] = useState<Interval>("yearly");
  const [action, setAction] = useState<Action>(null);
  const [error, setError] = useState<string | null>(null);

  // Returning from a successful Stripe checkout: poll /api/user/plan until
  // the webhook has flipped the account to Pro, then send them into the app.
  // The page stays in this "confirming" view until router.replace navigates
  // away, so a plain const (not state) is sufficient.
  const confirming = searchParams.get("status") === "success";

  useEffect(() => {
    if (!confirming) return;

    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 15; // ~30s of polling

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
        // ignore — retry below
      }
      if (cancelled) return;
      if (attempts >= maxAttempts) {
        // Webhook is slow — let them into the app anyway; the next
        // /api/user/plan read will settle the gate.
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
      setError(data?.error || "Could not switch to the Free plan. Please try again.");
    } catch {
      setError("Could not switch to the Free plan. Please try again.");
    } finally {
      setAction(null);
    }
  }, [router]);

  const choosePro = useCallback(async () => {
    setError(null);
    setAction("pro");
    try {
      const res = await fetch("/api/pricing/decision/pro", {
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
  }, [interval, router]);

  if (confirming) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-4">
        <Spinner size="lg" />
        <p className="text-themed-muted text-sm">
          Confirming your subscription...
        </p>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full flex flex-col items-center px-4 py-12">
      <div className="w-full max-w-3xl">
        {/* Header */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400 text-xs font-semibold mb-4">
            <Sparkles className="w-3 h-3" />
            Your 7-day free trial has ended
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-themed">
            Choose how you want to continue
          </h1>
          <p className="mt-2 text-themed-muted">
            Pick a plan to keep using RippleUGC. We will not charge you
            unless you choose Pro.
          </p>
        </div>

        {error && (
          <div className="mb-6 rounded-xl bg-red-500/10 border border-red-500/20 px-4 py-3 text-sm text-red-600 dark:text-red-400 text-center">
            {error}
          </div>
        )}

        {/* Feature comparison */}
        <GlassCard className="p-0 overflow-hidden mb-6">
          <div className="grid grid-cols-[1fr_auto_auto] text-sm">
            {/* Header row */}
            <div className="px-4 sm:px-5 py-3.5 border-b border-themed">
              <span className="text-xs font-semibold uppercase tracking-widest text-themed-dim">
                Feature
              </span>
            </div>
            <div className="px-3 sm:px-5 py-3.5 border-b border-themed text-center w-[88px] sm:w-[120px]">
              <span className="text-xs font-bold text-themed">Free</span>
            </div>
            <div className="px-3 sm:px-5 py-3.5 border-b border-themed text-center w-[88px] sm:w-[120px] bg-blue-500/5">
              <span className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 dark:text-blue-400">
                <Crown className="w-3 h-3" />
                Pro
              </span>
            </div>

            {/* Feature rows */}
            {PLAN_FEATURES.map((feature, i) => (
              <FeatureRow
                key={feature.name}
                feature={feature}
                last={i === PLAN_FEATURES.length - 1}
              />
            ))}
          </div>
        </GlassCard>

        {/* Pro billing toggle */}
        <div className="flex items-center justify-center gap-3 mb-6">
          <span
            className={`text-sm font-medium transition-colors ${
              interval === "monthly" ? "text-themed" : "text-themed-dim"
            }`}
          >
            Monthly
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={interval === "yearly"}
            aria-label="Toggle yearly billing"
            onClick={() =>
              setInterval((i) => (i === "monthly" ? "yearly" : "monthly"))
            }
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ${
              interval === "yearly" ? "bg-blue-600" : "bg-black/15 dark:bg-white/15"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow ring-0 transition-transform duration-200 mt-0.5 ${
                interval === "yearly" ? "translate-x-[22px]" : "translate-x-0.5"
              }`}
            />
          </button>
          <span
            className={`text-sm font-medium transition-colors ${
              interval === "yearly" ? "text-themed" : "text-themed-dim"
            }`}
          >
            Yearly
            <span className="ml-1.5 text-xs text-emerald-500 font-semibold">
              Save 33%
            </span>
          </span>
        </div>

        {/* Two action cards */}
        <div className="grid gap-4 sm:grid-cols-2">
          {/* Free */}
          <GlassCard className="p-6 flex flex-col">
            <p className="text-xs font-semibold uppercase tracking-widest text-themed-dim mb-1">
              Free
            </p>
            <div className="flex items-end gap-1 mb-1">
              <span className="text-3xl font-extrabold text-themed">$0</span>
              <span className="text-themed-muted mb-1 text-sm">/month</span>
            </div>
            <p className="text-xs text-themed-muted mb-5">
              Keep the essentials. Limited uploads and campaigns, no Pro
              tools.
            </p>
            <button
              onClick={chooseFree}
              disabled={action !== null}
              className="mt-auto w-full py-3 rounded-xl text-sm font-semibold text-themed border border-themed hover:bg-[var(--surface-hover)] disabled:opacity-60 transition-colors flex items-center justify-center gap-2"
            >
              {action === "free" ? (
                <>
                  <Spinner size="sm" />
                  Switching...
                </>
              ) : (
                "Downgrade to Free"
              )}
            </button>
          </GlassCard>

          {/* Pro */}
          <GlassCard
            glowColor="primary"
            className="p-6 flex flex-col border-blue-500/30 dark:border-blue-500/30"
          >
            <p className="text-xs font-semibold uppercase tracking-widest text-blue-500 mb-1">
              Creator Pro
            </p>
            <div className="flex items-end gap-1 mb-1">
              <span className="text-3xl font-extrabold text-themed">
                ${interval === "yearly" ? YEARLY_MONTHLY : MONTHLY_PRICE}
              </span>
              <span className="text-themed-muted mb-1 text-sm">/month</span>
            </div>
            <p className="text-xs mb-5">
              {interval === "yearly" ? (
                <span className="text-emerald-500">
                  ${YEARLY_TOTAL}/year — save $120. Cancel anytime.
                </span>
              ) : (
                <span className="text-themed-muted">
                  Billed monthly. Cancel anytime.
                </span>
              )}
            </p>
            <button
              onClick={choosePro}
              disabled={action !== null}
              className="mt-auto w-full py-3 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 transition-colors flex items-center justify-center gap-2"
            >
              {action === "pro" ? (
                <>
                  <Spinner size="sm" />
                  Redirecting...
                </>
              ) : (
                <>
                  <Crown className="w-4 h-4" />
                  Continue with Pro
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </GlassCard>
        </div>

        <p className="text-center text-xs text-themed-dim mt-6">
          You can upgrade or downgrade later from Settings.
        </p>
      </div>
    </div>
  );
}

function FeatureRow({
  feature,
  last,
}: {
  feature: (typeof PLAN_FEATURES)[number];
  last: boolean;
}) {
  const border = last ? "" : "border-b border-themed";
  return (
    <>
      <div className={`px-4 sm:px-5 py-3 text-themed-muted ${border}`}>
        {feature.name}
      </div>
      <div
        className={`px-3 sm:px-5 py-3 flex items-center justify-center w-[88px] sm:w-[120px] ${border}`}
      >
        {feature.free === false ? (
          <X className="w-4 h-4 text-red-400/70 shrink-0" />
        ) : (
          <span className="text-xs text-themed-muted text-center">
            {feature.free}
          </span>
        )}
      </div>
      <div
        className={`px-3 sm:px-5 py-3 flex items-center justify-center w-[88px] sm:w-[120px] bg-blue-500/5 ${border}`}
      >
        {feature.pro === true ? (
          <Check className="w-4 h-4 text-blue-500 shrink-0" />
        ) : (
          <span className="text-xs text-themed text-center font-medium">
            {feature.pro}
          </span>
        )}
      </div>
    </>
  );
}
