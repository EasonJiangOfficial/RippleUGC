"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import {
  Check,
  Crown,
  Sparkles,
  ChevronLeft,
  ChevronDown,
  X,
} from "lucide-react";
import { CompetitorComparisonTable } from "@/components/CompetitorComparisonTable";
import { motion, AnimatePresence } from "framer-motion";
import Link from "next/link";

type Interval = "monthly" | "yearly";

export default function PricingPage() {
  const router = useRouter();
  const [interval, setInterval] = useState<Interval>("yearly");
  const [loading, setLoading] = useState(false);
  const [breakdownOpen, setBreakdownOpen] = useState(false);

  const handleUpgrade = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ interval }),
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
      setLoading(false);
    }
  };

  const monthlyPrice = 30;
  const yearlyMonthly = 20;
  const yearlyTotal = 240;

  return (
    <div className="min-h-[80vh] flex flex-col items-center animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="w-full max-w-2xl px-4 py-8">
        <Link
          href="/settings"
          className="inline-flex items-center gap-1.5 text-sm text-themed-dim hover:text-themed-muted transition-colors mb-8"
        >
          <ChevronLeft className="w-4 h-4" />
          Settings
        </Link>

        <div className="text-center mb-10">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs font-semibold mb-4">
            <Sparkles className="w-3 h-3" />
            7-day free trial included
          </div>
          <h1 className="text-2xl font-bold text-themed">
            One plan. Full power.
          </h1>
          <p className="mt-2 text-themed-muted">
            Start with a 7-day free trial. Cancel anytime.
          </p>
        </div>

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mb-10">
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

        {/* Trial + Free plan info */}
        <div className="max-w-lg mx-auto mb-6 space-y-3">
          <GlassCard className="p-5 relative">
            <div className="flex items-center gap-2 mb-2">
              <Sparkles className="w-4 h-4 text-blue-500" />
              <p className="text-sm font-semibold text-themed">7-Day Free Trial</p>
            </div>
            <p className="text-xs text-themed-muted">All Pro features unlocked for 7 days. No credit card required.</p>
          </GlassCard>
          <GlassCard className="p-5 relative">
            <p className="text-xs font-semibold uppercase tracking-widest text-themed-dim mb-3">After trial (no subscription)</p>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
              <div className="flex items-center gap-2 text-themed-muted">
                <Check className="w-3.5 h-3.5 text-themed-dim shrink-0" />
                5 uploads/day
              </div>
              <div className="flex items-center gap-2 text-themed-dim">
                <X className="w-3.5 h-3.5 text-red-400/60 shrink-0" />
                Google Drive batch upload
              </div>
              <div className="flex items-center gap-2 text-themed-muted">
                <Check className="w-3.5 h-3.5 text-themed-dim shrink-0" />
                1 campaign
              </div>
              <div className="flex items-center gap-2 text-themed-dim">
                <X className="w-3.5 h-3.5 text-red-400/60 shrink-0" />
                Post planner templates
              </div>
              <div className="flex items-center gap-2 text-themed-muted">
                <Check className="w-3.5 h-3.5 text-themed-dim shrink-0" />
                3 refreshes/day
              </div>
              <div className="flex items-center gap-2 text-themed-dim">
                <X className="w-3.5 h-3.5 text-red-400/60 shrink-0" />
                Inspiration &amp; engagement bot
              </div>
            </div>
          </GlassCard>
        </div>

        {/* Pro plan card */}
        <GlassCard
          glowColor="primary"
          className="p-8 relative border-blue-500/30 dark:border-blue-500/30 max-w-lg mx-auto"
        >
          <div className="absolute -top-3.5 left-1/2 -translate-x-1/2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold px-4 py-1.5 rounded-full bg-blue-600 text-white whitespace-nowrap">
              <Sparkles className="w-3 h-3" />
              Launch Special
            </span>
          </div>

          <div className="mb-6">
            <p className="text-xs font-semibold uppercase tracking-widest text-blue-500 mb-2">
              Creator Pro
            </p>
            <div className="flex items-end gap-1">
              <span className="text-4xl sm:text-5xl font-extrabold text-themed">
                ${interval === "yearly" ? yearlyMonthly : monthlyPrice}
              </span>
              <span className="text-themed-muted mb-1.5 text-sm">/month</span>
            </div>
            {interval === "yearly" ? (
              <p className="text-sm text-emerald-500 mt-1">
                ${yearlyTotal}/year — save $120
              </p>
            ) : (
              <p className="text-sm text-themed-dim mt-1">Billed monthly</p>
            )}
          </div>

          {/* Collapsible value breakdown */}
          <button
            type="button"
            onClick={() => setBreakdownOpen((o) => !o)}
            className="w-full flex items-center justify-between rounded-xl bg-blue-500/10 border border-blue-500/20 px-4 py-3 text-sm font-semibold text-themed hover:bg-blue-500/15 transition-colors mb-4"
          >
            <span>See how 1 UGC video pays for itself</span>
            <motion.span
              animate={{ rotate: breakdownOpen ? 180 : 0 }}
              transition={{ duration: 0.2 }}
            >
              <ChevronDown className="w-4 h-4 text-themed-muted" />
            </motion.span>
          </button>
          <AnimatePresence initial={false}>
            {breakdownOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.25, ease: "easeInOut" }}
                className="overflow-hidden"
              >
                <div className="rounded-xl bg-blue-500/10 border border-blue-500/20 p-4 text-sm mb-4">
                  <p className="font-semibold text-themed mb-2">
                    1 UGC video covers the cost:
                  </p>
                  <div className="flex flex-col gap-1.5 text-themed-muted text-xs leading-relaxed">
                    <p>At $25 base pay per video, <span className="font-semibold text-themed">just 1 video pays for your entire month</span>.</p>
                    <p>Manual posting takes ~20 min per video. At 3 videos/day, that&apos;s <span className="font-semibold text-themed">30 hours/month</span> just uploading.</p>
                    <p>RippleUGC cuts that to minutes. Use those <span className="font-semibold text-themed">25+ extra hours to create 75 more videos</span> — worth <span className="font-semibold text-emerald-500">$1,875/month</span> at $25 each.</p>
                  </div>
                  <p className="text-[11px] text-themed-dim mt-2">Based on 3 videos/day, 20 min manual posting time, $25/video base pay.</p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <ul className="flex flex-col gap-2.5 text-sm text-themed-muted mb-8">
            {[
              "30 video uploads per day",
              "5 campaigns",
              "10 view refreshes per day",
              "Google Drive batch upload",
              "Post planner templates",
              "Video inspiration scraper",
              "Engagement scroll bot",
              "Auto-feedback (Discord/Slack)",
              "Priority support",
            ].map((item) => (
              <li key={item} className="flex items-center gap-2.5">
                <Check className="w-4 h-4 text-blue-500 shrink-0" />
                {item}
              </li>
            ))}
          </ul>

          <button
            onClick={handleUpgrade}
            disabled={loading}
            className="w-full py-3.5 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 transition-all flex items-center justify-center gap-2"
          >
            {loading ? (
              <>
                <Spinner size="sm" />
                Redirecting to checkout...
              </>
            ) : (
              <>
                <Crown className="w-4 h-4" />
                Subscribe — {interval === "yearly" ? `$${yearlyTotal}/yr` : `$${monthlyPrice}/mo`}
              </>
            )}
          </button>
          <p className="text-center text-xs text-themed-dim mt-3">
            Cancel anytime
          </p>
        </GlassCard>

        {/* Competitor comparison */}
        <div className="mt-16">
          <CompetitorComparisonTable variant="themed" />
        </div>
      </div>
    </div>
  );
}
