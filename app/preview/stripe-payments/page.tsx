"use client";

import { useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { motion } from "framer-motion";
import {
  Check,
  CreditCard,
  Sparkles,
  Shield,
  Zap,
  Crown,
  Star,
} from "lucide-react";

const plans = [
  {
    name: "Free",
    price: "$0",
    period: "forever",
    description: "Get started with the basics",
    features: [
      "1 social media account",
      "5 scheduled posts per month",
      "Basic content calendar",
      "Email support",
    ],
    current: false,
    cta: "Current Plan",
    highlight: false,
    icon: Star,
  },
  {
    name: "Pro",
    price: "$19",
    yearlyPrice: "$15",
    period: "/month",
    description: "Everything you need to scale your UGC",
    features: [
      "Unlimited social accounts",
      "Unlimited scheduled posts",
      "Video inspiration scraper",
      "Batch upload from Google Drive",
      "Earnings tracking & analytics",
      "Discord notifications",
      "Priority support",
      "5 daily view refreshes",
    ],
    current: false,
    cta: "Start Free Trial",
    highlight: true,
    icon: Crown,
  },
  {
    name: "Agency",
    price: "$49",
    yearlyPrice: "$39",
    period: "/month",
    description: "For teams managing multiple creators",
    features: [
      "Everything in Pro",
      "Up to 10 team members",
      "50 social accounts",
      "Brand management tools",
      "White-label reporting",
      "API access",
      "Dedicated account manager",
      "Custom integrations",
    ],
    current: false,
    cta: "Contact Sales",
    highlight: false,
    icon: Shield,
  },
];

export default function PreviewStripePayments() {
  const [yearly, setYearly] = useState(true);

  return (
    <div className="space-y-8">
      <div className="text-center">
        <h1 className="text-3xl font-bold text-black dark:text-white">Choose Your Plan</h1>
        <p className="mt-2 text-themed-muted">Start free, upgrade when you&apos;re ready. Cancel anytime.</p>
      </div>

      {/* Billing Toggle */}
      <div className="flex items-center justify-center gap-4">
        <span className={`text-sm ${!yearly ? "text-themed font-medium" : "text-themed-muted"}`}>Monthly</span>
        <button
          onClick={() => setYearly(!yearly)}
          className={`relative w-12 h-6 rounded-full transition-colors ${yearly ? "bg-blue-600" : "bg-black/20 dark:bg-white/20"}`}
        >
          <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow transition-transform ${yearly ? "translate-x-7" : "translate-x-1"}`} />
        </button>
        <span className={`text-sm ${yearly ? "text-themed font-medium" : "text-themed-muted"}`}>
          Yearly <span className="text-emerald-500 text-xs font-medium ml-1">Save 20%</span>
        </span>
      </div>

      {/* Plan Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
        {plans.map((plan, i) => {
          const Icon = plan.icon;
          return (
            <motion.div
              key={plan.name}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.1 }}
            >
              <div
                className={`relative rounded-2xl p-6 flex flex-col h-full ${
                  plan.highlight
                    ? "border-2 border-blue-600 bg-gradient-to-b from-blue-50 to-white dark:from-blue-950/20 dark:to-[#09090b] shadow-xl shadow-blue-600/10"
                    : "border border-themed bg-white dark:bg-[var(--background)]"
                }`}
              >
                {plan.highlight && (
                  <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-blue-600 text-white text-xs font-bold px-4 py-1.5 rounded-full whitespace-nowrap">
                    Most Popular
                  </div>
                )}

                <div className="flex items-center gap-3 mb-4">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                    plan.highlight ? "bg-blue-600/10 text-blue-600" : "bg-black/5 dark:bg-white/5 text-themed-muted"
                  }`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-themed">{plan.name}</h3>
                    <p className="text-xs text-themed-dim">{plan.description}</p>
                  </div>
                </div>

                <div className="mb-6">
                  <div className="flex items-baseline gap-1">
                    <span className="text-4xl font-bold text-themed">
                      {yearly && plan.yearlyPrice ? plan.yearlyPrice : plan.price}
                    </span>
                    <span className="text-sm text-themed-muted">{plan.period}</span>
                  </div>
                  {yearly && plan.yearlyPrice && (
                    <p className="text-xs text-themed-dim mt-1">
                      Billed ${yearly ? parseInt(plan.yearlyPrice.replace("$", "")) * 12 : parseInt(plan.price.replace("$", "")) * 12}/year
                    </p>
                  )}
                </div>

                <ul className="space-y-3 mb-8 flex-1">
                  {plan.features.map((f) => (
                    <li key={f} className="flex items-start gap-2.5 text-sm text-themed-muted">
                      <Check className={`w-4 h-4 mt-0.5 shrink-0 ${plan.highlight ? "text-blue-600" : "text-emerald-500"}`} />
                      {f}
                    </li>
                  ))}
                </ul>

                <button
                  className={`w-full py-3 rounded-xl text-sm font-semibold transition-all ${
                    plan.highlight
                      ? "bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-600/25"
                      : plan.name === "Free"
                      ? "bg-black/5 dark:bg-white/5 border border-themed text-themed-muted cursor-default"
                      : "bg-black/5 dark:bg-white/5 border border-themed text-themed hover:border-blue-600/30"
                  }`}
                >
                  {plan.cta}
                </button>
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* Trust badges */}
      <div className="flex items-center justify-center gap-8 pt-4">
        <div className="flex items-center gap-2 text-xs text-themed-dim">
          <Shield className="w-4 h-4" />
          Secured by Stripe
        </div>
        <div className="flex items-center gap-2 text-xs text-themed-dim">
          <CreditCard className="w-4 h-4" />
          Cancel anytime
        </div>
        <div className="flex items-center gap-2 text-xs text-themed-dim">
          <Zap className="w-4 h-4" />
          7-day free trial on Pro
        </div>
      </div>
    </div>
  );
}
