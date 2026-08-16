"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { safeInternalPath } from "@/lib/safe-redirect";
import { Toggle } from "@/components/ui/Toggle";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Check, Crown, Sparkles, ChevronLeft, X, Rocket } from "lucide-react";
import Link from "next/link";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import { planRefusalAction } from "@/lib/plan/refusal-action";
import {
  PRICING,
  PLAN_RAILS_SUMMARY,
  UGC_VIDEO_RATE,
  vidsForPrice,
  formatPrice,
  ANNUAL_DISCOUNT_PERCENT_MAX,
  SOLD_TIERS,
  type SoldTier,
} from "@/lib/pricing-display";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import { TRIAL_LIMIT_SENTENCE } from "@/app/trial-copy";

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

function PricingPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [interval, setInterval] = useState<Interval>("yearly");
  const [loading, setLoading] = useState<Tier | null>(null);
  const [checkoutError, setCheckoutError] = useState("");

  /**
   * The tier the visitor picked on a landing card, carried through signup
   * (`/register?plan=lite` → verify → here). Validated against the real
   * sold-tier list, so a junk param just highlights nothing. Purely visual —
   * it preselects a card, it grants nothing.
   */
  const highlightedTier = (() => {
    const raw = (searchParams?.get("plan") ?? "").trim().toLowerCase();
    return (SOLD_TIERS as readonly string[]).includes(raw)
      ? (raw as SoldTier)
      : null;
  })();

  const handleUpgrade = async (tier: Tier) => {
    setLoading(tier);
    setCheckoutError("");
    try {
      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier, interval }),
      });

      // S4 — /pricing is in the sitemap and ungated, so search traffic lands
      // here logged OUT and the first click used to be a native
      // alert("Unauthorized") with nowhere to go. Send them to sign in and
      // bring them straight back to the card they were buying.
      //
      // The callback is built and then RUN THROUGH safeInternalPath, which
      // returns a relative in-app path or the fallback — never an absolute URL.
      // An absolute callback is what got this domain flagged by Safe Browsing
      // once already.
      if (res.status === 401) {
        const back = safeInternalPath(
          `/pricing?plan=${tier.toLowerCase()}&interval=${interval}`,
          "/pricing",
        );
        router.push(`/login?callbackUrl=${encodeURIComponent(back)}`);
        return;
      }

      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else if (data.error === "Already subscribed") {
        router.push("/dashboard");
      } else {
        // A 409 that names a route (year→month / step-down → `/billing`)
        // must MOVE, not paint a red sentence. `planRefusalAction` is the
        // same validator every other refusal surface uses: same-origin
        // paths only. We still require `nextHref` itself — an
        // `upgradeRequired` body would otherwise loop this page.
        const named =
          typeof data.nextHref === "string" ? data.nextHref.trim() : "";
        const next = planRefusalAction(data);
        if (
          next &&
          named.startsWith("/") &&
          !named.startsWith("//")
        ) {
          router.push(next.href);
        } else {
          setCheckoutError(data.error || "Could not start checkout");
        }
      }
    } catch {
      setCheckoutError("Could not start checkout");
    } finally {
      setLoading(null);
    }
  };

  /* ⚠️ This page still SELLS the entry tier — that is a standing owner
     decision, not an oversight. The landing page stopped advertising it on
     2026-08-04, but /pricing is the checkout surface and pulling the tier
     from here is an unmade revenue decision. Restyle it; do not remove it. */
  const cards: Array<{
    tier: Tier;
    key: SoldTier;
    label: string;
    badge: string;
    badgeIcon: typeof Sparkles;
    highlighted: boolean;
  }> = [
    {
      tier: "LITE",
      key: "lite",
      label: "Ripple Lite",
      badge: "Entry",
      badgeIcon: Sparkles,
      highlighted: false,
    },
    {
      tier: "PRO",
      key: "pro",
      label: "Creator Pro",
      badge: "Most Popular",
      badgeIcon: Sparkles,
      highlighted: true,
    },
    {
      tier: "MAX",
      key: "max",
      label: "Ripple Max",
      badge: "Power Creator",
      badgeIcon: Rocket,
      highlighted: false,
    },
  ];

  return (
    <div className="min-h-[80vh] flex flex-col items-center">
      <div className="w-full max-w-4xl px-4 py-8">
        <Link
          href="/settings"
          className="mb-8 inline-flex items-center gap-1.5 text-body-sm text-themed-dim transition-colors duration-state ease-state hover:text-themed"
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          Settings
        </Link>

        <div className="text-center mb-8">
          <div className="flex flex-wrap items-center justify-center gap-2 mb-4">
            <span className="inline-flex items-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-1.5 font-mono text-micro uppercase text-[var(--color-success)]">
              <Sparkles className="w-3 h-3" aria-hidden="true" />
              Free trial: full Max access, no card required
            </span>
          </div>
          <h1 className="text-heading-1 text-themed">Pick your plan</h1>
          <p className="mt-2 text-body text-themed-muted">
            {/* Same shared sentence the landing page's trial card renders,
                sourced from app/trial-copy.ts so this can't say something
                different from lib/trial-gate.ts's actual enforcement. */}
            {TRIAL_LIMIT_SENTENCE} Cancel anytime.
          </p>
          {/* THE TWO RAILS. Without this line a buyer reads the credit numbers
              in the table below as their posting budget and prices the whole
              product wrong — API posting is free on every plan. Sourced from
              lib/plan-features.ts so all three pricing surfaces say it
              identically and none of them can drift. */}
          <p className="mx-auto mt-3 max-w-2xl text-body-sm text-themed-dim">
            {PLAN_RAILS_SUMMARY}
          </p>
        </div>

        {/* Checkout failure, in the page — was a native alert(). */}
        {checkoutError && (
          <p
            role="alert"
            data-testid="pricing-checkout-error"
            className="mx-auto mb-6 max-w-lg border border-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] p-3 text-center text-body-sm text-[var(--color-danger)]"
          >
            {checkoutError}
          </p>
        )}

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mb-8">
          <span
            className={`text-body-sm font-medium transition-colors duration-state ease-state ${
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
            className={`text-body-sm font-medium transition-colors duration-state ease-state ${
              interval === "yearly" ? "text-themed" : "text-themed-dim"
            }`}
          >
            Yearly
            <span className="ml-1.5 font-mono text-micro uppercase text-[var(--color-success)]">
              save up to {ANNUAL_DISCOUNT_PERCENT_MAX}%
            </span>
          </span>
        </div>

        {/* Tier cards. Flat raised surfaces on a hairline; the recommended
            card is the one that takes the Klein frame — selection, per the
            spec, is the only thing Klein is spent on besides the action. */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {cards.map((c) => {
            const price = PRICING[c.key];
            const BadgeIcon = c.badgeIcon;
            const monthly =
              interval === "yearly" ? price.yearlyMonthly : price.monthly;
            // The card the visitor actually chose on the landing page wins the
            // frame — otherwise "Choose Lite" lands on a page where Pro is the
            // one wearing the selected border, which is the same lie in a
            // different place.
            const chosen = highlightedTier === c.key;
            return (
              <div
                key={c.tier}
                data-testid={chosen ? "pricing-card-chosen" : undefined}
                className={`relative flex flex-col bg-[var(--surface)] p-7 ${
                  chosen || (c.highlighted && !highlightedTier)
                    ? "border-2 border-[var(--color-primary)]"
                    : "border border-[var(--hairline)]"
                }`}
              >
                <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                  <span
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap px-4 py-1.5 font-mono text-micro uppercase ${
                      c.highlighted
                        ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
                        : "border border-[var(--border-strong)] bg-[var(--surface)] text-themed-muted"
                    }`}
                  >
                    <BadgeIcon className="w-3 h-3" aria-hidden="true" />
                    {c.badge}
                  </span>
                </div>

                <div className="mb-5">
                  <p className="mb-2 font-mono text-micro uppercase text-themed-muted">
                    {c.label}
                  </p>
                  <div className="flex items-end gap-1">
                    <span className="nums text-4xl font-extrabold leading-none tracking-tight text-themed">
                      {vidsForPrice(monthly)}
                    </span>
                    <span className="text-heading-3 text-themed">
                      UGC videos
                      <span className="text-body-sm font-normal text-themed-dim">
                        {" "}
                        /mo
                      </span>
                    </span>
                  </div>
                  <p className="mt-1 text-body-sm text-themed-dim">
                    <span className="nums">${formatPrice(monthly)}</span>/mo, the
                    price of <span className="nums">{vidsForPrice(monthly)}</span>{" "}
                    UGC videos at <span className="nums">${UGC_VIDEO_RATE}</span>{" "}
                    each
                  </p>
                  {interval === "yearly" ? (
                    <p className="mt-1 text-body-sm text-[var(--color-success)]">
                      <span className="nums">
                        ${price.yearlyTotal.toLocaleString("en-US")}
                      </span>
                      /year billed annually &middot; {price.annualDiscountPercent}% off
                    </p>
                  ) : (
                    <p className="mt-1 text-body-sm text-themed-dim">
                      Billed monthly
                    </p>
                  )}
                  <PlanEarningsBadge plan={c.key} className="mt-3" />
                </div>

                <ul className="mb-7 flex flex-1 flex-col gap-2.5 text-body-sm text-themed-muted">
                  {PLAN_FEATURES.map((f) => {
                    const line = tierValue(f, c.key);
                    if (!line) {
                      return (
                        <li
                          key={f.name}
                          className="flex items-center gap-2.5 text-themed-dim"
                        >
                          <X
                            className="w-4 h-4 shrink-0 text-themed-dim"
                            aria-hidden="true"
                          />
                          <span className="line-through decoration-[var(--hairline)]">
                            {f.name}
                          </span>
                        </li>
                      );
                    }
                    return (
                      <li key={f.name} className="flex items-center gap-2.5">
                        <Check
                          className="w-4 h-4 shrink-0 text-[var(--color-success)]"
                          aria-hidden="true"
                        />
                        {line}
                      </li>
                    );
                  })}
                </ul>

                {/* One Klein-filled primary per card; the surrounding grid
                    reads its hierarchy off the card frame, not three fills. */}
                <button
                  onClick={() => handleUpgrade(c.tier)}
                  disabled={loading !== null}
                  className={`flex w-full items-center justify-center gap-2 py-3.5 text-body-sm font-semibold transition-colors duration-state ease-state disabled:opacity-60 ${
                    c.highlighted
                      ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)] hover:bg-[var(--color-primary-hover)]"
                      : "border border-[var(--border-strong)] text-themed hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
                  }`}
                >
                  {loading === c.tier ? (
                    <>
                      <RippleLoader
                        variant="inline"
                        hideLabel
                        color="current"
                        label="Redirecting to checkout"
                        size={14}
                      />
                      Redirecting...
                    </>
                  ) : (
                    <>
                      {c.highlighted ? (
                        <Crown className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Rocket className="w-4 h-4" aria-hidden="true" />
                      )}
                      Get {c.label}
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>

        {/* No-subscription note.
            This used to describe the Free PLAN and list what it included. FREE
            is no longer a plan — it is the internal state for "no active
            subscription" (spec Q17), and it grants no access. Describing it as
            a tier with features would advertise something we do not sell and
            do not deliver. */}
        <p className="mx-auto mt-6 max-w-lg text-center text-body-sm text-themed-dim">
          No subscription after your trial? Your account and data are kept, but
          scheduling and posting are paused until you pick a plan.
        </p>
      </div>
    </div>
  );
}

export default function PricingPage() {
  // useSearchParams() needs a Suspense boundary to keep the route statically
  // renderable (Next App Router).
  return (
    <Suspense fallback={null}>
      <PricingPageInner />
    </Suspense>
  );
}
