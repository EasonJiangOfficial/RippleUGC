"use client";

import { useState } from "react";
import { TRIAL_INCLUDES_SENTENCE, TRIAL_LIMIT_SENTENCE } from "@/app/trial-copy";
import { useRouter } from "next/navigation";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Toggle } from "@/components/ui/Toggle";
import { Check, ChevronLeft, X } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import {
  NON_PHONE_POSTING_FEATURE,
  PLAN_FEATURES,
  PLAN_LIMITS,
  type PlanFeature,
} from "@/lib/plan-features";
import { NonPhonePostingTip } from "@/components/pricing/NonPhonePostingTip";
import {
  PLAN_CARD_TAGLINES,
  tierDeltaFeatures,
  tierInheritLine,
  PRICING,
  formatPrice,
  ANNUAL_DISCOUNT_PERCENT_MAX,
  SOLD_TIERS,
  type SoldTier,
} from "@/lib/pricing-display";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { safeInternalPath } from "@/lib/safe-redirect";
import { planRefusalAction } from "@/lib/plan/refusal-action";
import {
  parseBillingInterval,
  type BillingInterval,
} from "@/lib/pricing/interval";

/**
 * RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md) — the in-app
 * upgrade page, reached from Settings.
 *
 * The old page put a FILLED BLUE button on both cards, which is the exact
 * thing spec §6 rules out: "If a screen appears to need two blue buttons, one
 * of them is not primary." Pro was already flagged `highlighted` and labelled
 * Most Popular, so Pro keeps the one filled accent and Max takes the neutral
 * ghost. Both still start the same checkout; only the fill changed.
 *
 * Also gone: the `glowColor="primary"` GlassCard halo (decorative elevation —
 * this language uses the surface ladder and a hairline), the fixed
 * `blue-500/30` and `emerald-500` literals that could not flip with the theme,
 * and the `text-red-400/50` cross beside an excluded feature. A cross that
 * says "not in this plan" is a LABEL, not a failure, so it is neutral now;
 * red is reserved for state that has actually gone wrong.
 *
 * Behaviour is untouched: POST /api/stripe/checkout with { tier, interval },
 * the "Already subscribed" bounce to /dashboard, and the alert() failure path.
 */

/**
 * ⛳ THE UNION MOVED TO lib/pricing/interval.ts (2026-09-04), because three
 * surfaces now have to agree on it: this page, the landing cards' toggle and
 * `app/register/page.tsx`, which forwards the choice between them.
 */
type Interval = BillingInterval;
/** Upper-case tier ids, as `/api/stripe/checkout` expects them. */
type Tier = "LITE" | "PRO" | "MAX";

/** Render the value for a tier as a feature-row line, or null to omit. */
function tierValue(f: PlanFeature, tier: SoldTier): string | null {
  const v = f[tier];
  if (v === false) return null;
  if (v === true) return f.name;
  return `${f.name}: ${v}`;
}

/**
 * ═══ INCLUDED FIRST, AND STILL COMPARABLE ACROSS THE THREE CARDS ══════════
 * Owner, 2026-08-31: "for the benefits put the ones that the plans dont have
 * toward the bottom". Sorting each card's list independently would satisfy
 * that and destroy the other half of the table's job — "Research agent" would
 * sit at a different height in every column and a reader could no longer scan
 * across tiers.
 *
 * Both hold at once because THE SOLD TIERS ARE STRICTLY NESTED
 * (lite ⊆ pro ⊆ max). Order the rows ONCE by how many tiers include them —
 * all-three rows, then pro+max rows, then max-only rows — and every card reads
 * its rows out of that ONE order while each card's own ✓ rows all land above
 * its own ✗ rows. `sort` is stable, so the canonical PLAN_FEATURES order
 * survives inside each group.
 *
 * ⬅️ "THE SAME ROW AT THE SAME INDEX" STOPPED BEING TRUE ON 2026-09-03, when
 * Pro and Max stopped restating the rows they inherit (see DELTA_FEATURES
 * below). The shared ORDER is what survives and is what still matters: a row
 * a card does show is in the same relative position as on every other card.
 *
 * ⚠️ If a tier ever gains something a higher tier lacks, the nesting breaks
 * and a card would show a ✗ above a ✓. `app/pricing/__tests__/
 * pricing-card-feature-order.test.ts` fails the moment that happens.
 */
const includedTierCount = (f: PlanFeature) =>
  SOLD_TIERS.filter((t) => f[t] !== false).length;

const CARD_FEATURES: readonly PlanFeature[] = [...PLAN_FEATURES].sort(
  (a, b) => includedTierCount(b) - includedTierCount(a),
);

/**
 * ═══ …AND EACH CARD NOW SHOWS ONLY WHAT IT CHANGES ════════════════════════
 * Owner, 2026-09-03: *"There are too many items for Pro and Max. Instead of
 * restating everything that the previous plans have, they should just say
 * 'everything in Lite' or 'everything in Pro' and then whatever is different,
 * obviously list that."* Pro and Max were restating nine rows that were
 * word-for-word identical to the tier below, and the actual upgrade — 5 UGC
 * Deals, 60 posts a day, 90 credits — was buried in the middle of them.
 *
 * `tierDeltaFeatures` (lib/pricing-display.ts) computes the difference from
 * the SAME table this card renders, so a limit change in `PLAN_LIMITS` moves
 * these lists without anyone editing three of them. A row whose NUMBER changed
 * counts as a delta; a row identical to the tier below does not appear.
 *
 * ⚠️ THE SORT ABOVE STILL RUNS FIRST, so the ✗ rows are still last on every
 * card (owner, 2026-08-31) and the rows a card does keep are still in the one
 * canonical order.
 */
const DELTA_FEATURES: Readonly<Record<SoldTier, readonly PlanFeature[]>> = {
  lite: tierDeltaFeatures(CARD_FEATURES, "lite"),
  pro: tierDeltaFeatures(CARD_FEATURES, "pro"),
  max: tierDeltaFeatures(CARD_FEATURES, "max"),
};

function PricingPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  /**
   * ⛳ THE INTERVAL IS READ OFF THE URL FIRST (2026-09-04), AND YEARLY IS ONLY
   * THE FALLBACK.
   *
   * It was a bare `useState<Interval>("yearly")` and this page never looked at
   * a param, so the Monthly/Yearly toggle on the landing cards was decorative:
   * a visitor who chose Monthly, clicked a plan and signed up arrived here on
   * the yearly card, with no sign their answer had been dropped. The landing
   * card carries `&interval=` now and `app/register/page.tsx` forwards it.
   *
   * ⚠️ YEARLY REMAINS THIS SURFACE'S OWN DEFAULT and that is unchanged — a
   * direct visit, a bookmarked `/pricing`, or a junk `?interval=annual` all
   * open exactly as they did. `parseBillingInterval` never guesses.
   *
   * ⚠️ A LAZY INITIALISER, NOT AN EFFECT. The param is on hand at the first
   * render, so this paints the right card once instead of showing yearly and
   * then flipping under the reader.
   */
  const [interval, setInterval] = useState<Interval>(() =>
    parseBillingInterval(searchParams?.get("interval"), "yearly"),
  );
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
    /** The ONE filled accent on this view (spec §6). */
    primary: boolean;
  }> = [
    {
      tier: "LITE",
      key: "lite",
      label: "Ripple Lite",
      badge: "Entry",
      primary: false,
    },
    {
      tier: "PRO",
      key: "pro",
      label: "Creator Pro",
      badge: "Most popular",
      primary: true,
    },
    {
      tier: "MAX",
      key: "max",
      label: "Ripple Max",
      badge: "Power creator",
      primary: false,
    },
  ];

  const yearly = interval === "yearly";

  return (
    <div className="mx-auto w-full max-w-[1080px] px-6 py-12 sm:py-16">
      <Link
        href="/settings"
        className="inline-flex items-center gap-1 text-[13px] text-[var(--text-muted)] transition-colors duration-state ease-state hover:text-[var(--text-primary)]"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
        Settings
      </Link>

      {/* ── One focal heading, left-aligned ─────────────────────────── */}
      <div className="mt-8 max-w-[560px]">
        <h1 className="text-[32px] font-normal leading-[1.13] tracking-[-0.022em] text-[var(--text-primary)]">
          Pick your plan
        </h1>
        <p className="mt-3 text-[15px] leading-[1.6] tracking-[-0.011em] text-[var(--text-muted)]">
          {TRIAL_INCLUDES_SENTENCE} {TRIAL_LIMIT_SENTENCE} Cancel anytime.
        </p>
        {/* THE TWO RAILS used to be restated here as a paragraph
            (PLAN_RAILS_SUMMARY). Owner, 2026-08-31: "remove this subtext".
            It is safe to remove from THIS surface ONLY because every card
            below now states both halves of it as its own feature row, on
            every tier: "API auto-posting: no credits, ever: N / day" and
            "Credits for premium posting & editing (...)" — the latter as a
            ✗ row on Lite, which still says what credits are for. The fact is
            not gone, it is stated per card. Still pinned by
            lib/__tests__/pricing-two-rails-honesty.test.ts, which now
            asserts THE FACT survives on each surface rather than that this
            one sentence renders. */}
      </div>

      {/* Checkout failure, in the page — this was a native alert(), and after
          the V2 merge it was set into state and never rendered at all. */}
      {checkoutError && (
        <p
          role="alert"
          data-testid="pricing-checkout-error"
          className="mt-6 max-w-[560px] rounded-md border border-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] p-3 text-[13px] leading-[1.6] text-[var(--color-danger)]"
        >
          {checkoutError}
        </p>
      )}

      {/* ── Billing interval ────────────────────────────────────────── */}
      <div className="mt-8 flex items-center gap-3">
        <span
          className={cn(
            "text-[13px] transition-colors duration-state ease-state",
            yearly ? "text-[var(--text-muted)]" : "text-[var(--text-primary)]",
          )}
        >
          Monthly
        </span>
        <Toggle
          checked={yearly}
          onChange={(next) => setInterval(next ? "yearly" : "monthly")}
          ariaLabel="Toggle yearly billing"
          tone="blue"
        />
        <span
          className={cn(
            "text-[13px] transition-colors duration-state ease-state",
            yearly ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]",
          )}
        >
          Yearly
        </span>
        {/* Neutral, not the success token: a discount label is a LABEL, not
            state (spec §2). The single "money goes up" signal on this view is
            PlanEarningsBadge. */}
        {/* ⚠️ IT SAID "29%" AND THE REAL MAXIMUM IS 26%. The three declared
            annual discounts are 10 / 20 / 26 (ANNUAL_DISCOUNT_PERCENT in
            lib/pricing-display.ts); 29 was Pro's discount back when Pro cost
            $129 and nothing moved this literal when the price did. It reads
            off the exported max now, so it cannot drift again. */}
        <span className="text-[13px] text-[var(--text-faint)]">
          Save up to {ANNUAL_DISCOUNT_PERCENT_MAX}%
        </span>
      </div>

      {/* ── Tier panels — Lite + Pro + Max ──────────────────────────── */}
      {/* ROOM, at every width (owner, 2026-08-31: "these cards are too compact
          together allow more room"). Spacing is the 4px scale in
          docs/design/ripple-v2-visual-spec.md §"Spacing scale": gap 16 → 24,
          card padding 24 → 32 once there is width to spend.

          ⚠️ THREE COLUMNS START AT `lg`, NOT `md`. At 768 a three-up grid in
          this container gives each card 224px — 176px of content once padding
          is removed — which is tighter than the layout this was meant to fix.
          768–1023 stays two-up (~348–475px cards) and three-up begins at 1024,
          where a column is 309px. */}
      <div className="mt-8 grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-3">
        {cards.map((c) => {
          const price = PRICING[c.key];
          const monthly = yearly ? price.yearlyMonthly : price.monthly;
          // The card the visitor actually chose on the landing page wins the
          // frame — otherwise "Choose Lite" lands on a page where Pro is the
          // one wearing the selected border, which is the same lie in a
          // different place.
          const chosen = highlightedTier === c.key;
          return (
            <div
              key={c.tier}
              data-testid={chosen ? "pricing-card-chosen" : undefined}
              className={cn(
                "flex flex-col rounded-xl border bg-[var(--surface)] p-6 xl:p-8",
                chosen || (c.primary && !highlightedTier)
                  ? "border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                  : "border-[var(--glass-border)]",
              )}
            >
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[15px] font-medium text-[var(--text-primary)]">
                  {c.label}
                </h2>
                <span
                  className={cn(
                    "inline-flex h-5 shrink-0 items-center rounded-sm border px-1.5 text-[12px] leading-none",
                    c.primary
                      ? "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--link)]"
                      : "border-[var(--glass-border)] bg-[var(--surface-hover)] text-[var(--text-muted)]",
                  )}
                >
                  {c.badge}
                </span>
              </div>
              <p className="mt-1.5 text-[13px] leading-[1.45] text-[var(--text-muted)]">
                {PLAN_CARD_TAGLINES[c.key]}
              </p>

              {/* ⛳ THE BIG NUMBER IS THE PRICE. Owner, 2026-09-04: *"Honestly
                  instead of framing it as charging per UGC video, just use the
                  actual price because if they filled out the form they can see
                  the potential earnings they have."* Same composition as
                  app/LandingClient.tsx: `$` + `formatPrice(interval price)` at
                  the headline size, the "/mo" unit beside it, and the billing
                  line under it. Sizes stay this page's own tokens (44px /
                  font-medium, the RIPPLE x LINEAR spec) rather than the
                  landing's `text-5xl font-extrabold` — one framing, each
                  surface's own scale.

                  `dir="ltr"` keeps the `$` in front of the figure in RTL
                  locales, and `formatPrice` keeps a future $107.50 from
                  rendering as "107.5". */}
              <div className="mt-6 flex items-baseline gap-2" dir="ltr">
                <span className="nums text-[44px] font-medium leading-none tracking-[-0.022em] text-[var(--text-primary)]">
                  ${formatPrice(monthly)}
                </span>
                <span className="text-[15px] text-[var(--text-body)]">/mo</span>
              </div>
              {/* `mt-2`, not `mt-1`: this used to hang off a 13px line and now
                  hangs off the 44px price, so it keeps the same gap the card
                  had under its headline. `toLocaleString` so "$1,428" does not
                  read as "$1428" directly beneath a formatted price. */}
              <p className="mt-2 text-[13px] text-[var(--text-faint)]">
                {yearly
                  ? `$${price.yearlyTotal.toLocaleString("en-US")}/year billed annually`
                  : "Billed monthly"}
              </p>

              <PlanEarningsBadge plan={c.key} className="mt-4" />

              {/* ── What this tier CHANGES, then what it still lacks ────
                  The inheritance line is a promise about the ✓ group ONLY.
                  A ✗ row directly under "Everything in Lite, plus:" reads as
                  a contradiction, so the absences sit in their own labelled
                  group beneath it. Lite gets no line (it inherits from
                  nothing) and still lists in full. */}
              <div className="mt-6 flex flex-1 flex-col border-t border-[var(--glass-border)] pt-6 text-[13px] leading-[1.45]">
                {(() => {
                  const rows = DELTA_FEATURES[c.key];
                  const included = rows.filter((f) => f[c.key] !== false);
                  const absent = rows.filter((f) => f[c.key] === false);
                  const inherit = tierInheritLine(c.key);
                  return (
                    <>
                      {inherit ? (
                        <p
                          data-testid="plan-inherit-line"
                          className="mb-3 font-medium text-[var(--text-primary)]"
                        >
                          {inherit}
                        </p>
                      ) : null}
                      <ul className="flex flex-col gap-3">
                        {included.map((f) => (
                          <li
                            key={f.name}
                            className="flex items-start gap-2.5 text-[var(--text-body)]"
                          >
                            <Check className="mt-px h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]" />
                            <span className="inline-flex items-start gap-1">
                              {tierValue(f, c.key)}
                              {f.name === NON_PHONE_POSTING_FEATURE ? (
                                <NonPhonePostingTip />
                              ) : null}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {absent.length > 0 ? (
                        <>
                          <p className="mt-5 text-[var(--text-muted)]">
                            Not in this plan:
                          </p>
                          <ul className="mt-3 flex flex-col gap-3">
                            {absent.map((f) => (
                              <li
                                key={f.name}
                                className={cn(
                                  "flex items-start gap-2.5",
                                  // Not in this plan is a LABEL, and a label
                                  // has to be readable: --text-faint (#62666d
                                  // on dark) sits under 4.5:1 on --surface.
                                  // --text-muted is the dimmest token that
                                  // clears it in BOTH themes.
                                  "text-[var(--text-muted)]",
                                )}
                              >
                                {/* A cross here means "not in this plan" — a
                                    label, not a failure. Neutral, never the
                                    danger token. */}
                                <X className="mt-px h-3.5 w-3.5 shrink-0" />
                                <span>{f.name}</span>
                              </li>
                            ))}
                          </ul>
                        </>
                      ) : null}
                    </>
                  );
                })()}
              </div>

              <button
                onClick={() => handleUpgrade(c.tier)}
                disabled={loading !== null}
                className={cn(
                  "mt-6 flex h-9 w-full items-center justify-center gap-2 rounded-md text-[13px] font-medium transition-colors duration-state ease-state",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--surface)]",
                  "disabled:pointer-events-none disabled:opacity-60",
                  // Mobile touch target: pad the HIT AREA, not the visual box.
                  "after:content-[''] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-1 relative",
                  c.primary
                    ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
                    : "border border-[var(--border-strong)] text-[var(--text-body)] hover:bg-[var(--surface-hover)]",
                )}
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
                  `Get ${c.label}`
                )}
              </button>
            </div>
          );
        })}
      </div>

      {/* ── What happens if you pick nothing ────────────────────────── */}
      {/* This used to describe the Free PLAN and list what it included. FREE
          is no longer a plan — it is the internal state for "no active
          subscription" (spec Q17), and it grants no access. Describing it as a
          tier with features would advertise something we do not sell and do
          not deliver. */}
      <p className="mt-6 max-w-[560px] text-[13px] leading-[1.6] text-[var(--text-faint)]">
        No subscription after your trial? Your account and data are kept, but
        scheduling and posting are paused until you pick a plan.
      </p>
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
