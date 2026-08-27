"use client";

import { useCallback, useEffect, useState } from "react";
import {
  FREE_PLAN_RETIRED_HEADLINE,
  TRIAL_ENDED_HEADLINE,
} from "@/app/trial-copy";
import { useRouter, useSearchParams } from "next/navigation";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Toggle } from "@/components/ui/Toggle";
import { Table, type TableColumn } from "@/components/ui/Table";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import {
  PLAN_FEATURES,
  PLAN_RAILS_SUMMARY,
  type PlanFeature,
} from "@/lib/plan-features";
import {
  PLAN_CARD_HIGHLIGHTS,
  PLAN_CARD_TAGLINES,
  PRICING,
  UGC_VIDEO_RATE,
  vidsForPrice,
  type SoldTier,
} from "@/lib/pricing-display";
import { cn } from "@/lib/utils";
import { AlertCircle, Check, X } from "lucide-react";
import { signOut } from "next-auth/react";

type Interval = "monthly" | "yearly";
type Action = SoldTier | null;

/**
 * Forced pricing decision page (post-trial, and now post-free-plan-retirement).
 *
 * Trial users are on MAX during the trial. When it ends they must choose:
 * Keep Max (checkout), Downgrade to Pro (checkout), or step down to Lite.
 * The card is never charged until they pick a paid tier. TrialGate routes
 * expired-trial users here and blocks the rest of the app until they decide.
 *
 * ═══ RIPPLE x LINEAR redesign ══════════════════════════════════════════════
 * Three filled blue buttons stood side by side here, which is spec §6 broken
 * three times over. Only ONE choice is being recommended — Max, the plan the
 * user is already on and the one the badge calls out — so Max keeps the filled
 * accent and Pro and Lite become neutral ghosts. Every button still fires the
 * same handler it did before.
 *
 * ⚠️ A REAL COPY DEFECT, not a restyle: this page hand-wrote its own
 * CARD_HIGHLIGHTS and advertised Max as including "AI Video Feedback" and a
 * "Free portfolio website". Both of those feature UIs are DISABLED (see the
 * commented-out blocks the app/__tests__/landing-no-ai-feedback.test.ts guard
 * pins), so the one screen a user must pay from was promising two things they
 * could not then use. The local copies are deleted; both the taglines and the
 * highlights now come from lib/pricing-display.ts, the same source the landing
 * cards read, which lists shipped features only and derives its numbers from
 * PLAN_LIMITS.
 *
 * The comparison grid also stops striping rows in tinted blue. A price table
 * is not an action, so it gets no accent (spec §6); the columns are separated
 * by hairlines, which is what carries structure in this language.
 *
 * ═══ THE DECLINE-TO-FREE LINK IS GONE (owner, 2026-08-11) ══════════════════
 * It used to be possible to "decline" (POST /api/pricing/decision/free) and
 * land in the dashboard with posting paused. That is no longer a coherent
 * exit: the owner's ruling is "there will no longer be a free plan", and
 * `needsFreePlanUpgrade` gates on the STORED plan being FREE regardless of
 * `trialDecisionMade` — so declining would just set plan=FREE and bounce the
 * user straight back to this same page. Removing the exit entirely was still
 * not an option (a gate with no way out is a support ticket), so the exit is
 * now Sign out, not a fake downgrade.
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

  const [signingOut, setSigningOut] = useState(false);

  /**
   * WHICH WALL IS THIS? Two different cohorts are routed here and only one of
   * them ever had a trial — see FREE_PLAN_RETIRED_HEADLINE in app/trial-copy.ts.
   * `null` = not yet known (we render the loader rather than flash the wrong
   * sentence); a failed/blocked fetch resolves to `true`, the status-quo copy
   * and by far the larger cohort, so a transient 500 never turns the paywall
   * into an error card.
   */
  const [hadTrial, setHadTrial] = useState<boolean | null>(null);

  useEffect(() => {
    // The ?status=success path renders its own full-page loader and then
    // navigates away — it never shows this copy, so don't make it wait.
    if (confirming) {
      setHadTrial(true);
      return;
    }
    let cancelled = false;
    fetch("/api/user/plan", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        // `trial.trialEndsAt` is the MARKER that this account has a trial. It is
        // never compared to `now` (lib/plan.ts) — presence is the whole test.
        setHadTrial(data ? data?.trial?.trialEndsAt != null : true);
      })
      .catch(() => {
        if (!cancelled) setHadTrial(true);
      });
    return () => {
      cancelled = true;
    };
  }, [confirming]);

  const handleSignOut = useCallback(async () => {
    setSigningOut(true);
    await signOut({ callbackUrl: "/login" });
  }, []);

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
    // variant="drop" is itself the full-page state (fixed inset-0 on the
    // themed ground), so it needs no centering wrapper of its own.
    return <RippleLoader variant="drop" label="Confirming your subscription" />;
  }

  if (hadTrial === null) {
    return <RippleLoader variant="drop" label="Loading your plan" />;
  }

  // Order: Lite (left) · Pro (middle) · Max (right) — ascending, matching
  // SOLD_TIERS. Every card is a real checkout; the decline path is the link
  // rendered under the grid, not a card.
  const cards = [
    {
      key: "lite" as const,
      label: "Lite",
      price: PRICING.lite,
      badge: "",
      cta: hadTrial ? "Continue with Lite" : "Choose Lite",
      onClick: () => choosePaid("lite"),
      /** The ONE filled accent on this view (spec §6). */
      primary: false,
    },
    {
      key: "pro" as const,
      label: "Pro",
      price: PRICING.pro,
      badge: "",
      cta: hadTrial ? "Downgrade to Pro" : "Choose Pro",
      onClick: () => choosePaid("pro"),
      primary: false,
    },
    {
      key: "max" as const,
      label: "Max",
      price: PRICING.max,
      badge: hadTrial ? "Your trial plan" : "",
      cta: hadTrial ? "Keep Max" : "Choose Max",
      onClick: () => choosePaid("max"),
      primary: true,
    },
  ] satisfies ReadonlyArray<{ key: SoldTier; [k: string]: unknown }>;

  const yearly = interval === "yearly";

  return (
    <div className="mx-auto w-full max-w-[1080px] px-6 py-12 sm:py-16">
      {/* ── One focal heading, left-aligned ─────────────────────────── */}
      <div className="max-w-[620px]">
        <p className="text-[13px] text-[var(--color-warning)]">
          {hadTrial ? TRIAL_ENDED_HEADLINE : FREE_PLAN_RETIRED_HEADLINE}
        </p>
        <h1 className="mt-3 text-[32px] font-normal leading-[1.13] tracking-[-0.022em] text-[var(--text-primary)]">
          Choose your plan
        </h1>
        <p className="mt-3 text-[15px] leading-[1.6] tracking-[-0.011em] text-[var(--text-muted)]">
          {hadTrial
            ? "You've been on Max during your trial. Keep it, step down to Pro, or step down to Lite."
            : "Pick the plan you want to post on. Lite, Pro and Max all post to your accounts."}{" "}
          <span className="text-[var(--text-body)]">
            No charge until you pick a paid plan.
          </span>
        </p>
        {/* THE TWO RAILS. Without this line a buyer reads the credit numbers
            in the table below as their posting budget and prices the whole
            product wrong — API posting is free on every plan. Sourced from
            lib/plan-features.ts so all three pricing surfaces say it
            identically and none of them can drift. Lost in the V2 merge and
            restored; pinned by lib/__tests__/pricing-two-rails-honesty.test.ts. */}
        <p className="mt-3 max-w-[560px] text-[13px] leading-[1.6] text-[var(--text-faint)]">
          {PLAN_RAILS_SUMMARY}
        </p>
      </div>

      {error && (
        <div className="mt-6 flex max-w-[620px] items-start gap-2 rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] p-2.5 text-[13px] leading-[1.45] text-[var(--color-danger)]">
          <AlertCircle size={15} className="mt-[1px] shrink-0" />
          <p>{error}</p>
        </div>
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
        <span className="text-[13px] text-[var(--text-faint)]">
          Save up to 29%
        </span>
      </div>

      {/* ── The three choices ───────────────────────────────────────── */}
      <div className="mt-8 grid grid-cols-1 items-stretch gap-4 md:grid-cols-3">
        {cards.map((c) => {
          const monthly = c.price
            ? yearly
              ? c.price.yearlyMonthly
              : c.price.monthly
            : 0;
          const videos = c.price ? vidsForPrice(monthly) : 0;
          return (
            <div
              key={c.key}
              className={cn(
                "flex flex-col rounded-xl border bg-[var(--surface)] p-6",
                c.primary
                  ? "border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                  : "border-[var(--glass-border)]",
              )}
            >
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[15px] font-medium text-[var(--text-primary)]">
                  {c.label}
                </h2>
                {c.badge && (
                  <span className="inline-flex h-5 shrink-0 items-center rounded-sm border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] px-1.5 text-[12px] leading-none text-[var(--link)]">
                    {c.badge}
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-[13px] leading-[1.45] text-[var(--text-muted)]">
                {PLAN_CARD_TAGLINES[c.key]}
              </p>

              {c.price ? (
                <>
                  <div className="mt-6 flex items-baseline gap-2">
                    <span className="nums text-[44px] font-medium leading-none tracking-[-0.022em] text-[var(--text-primary)]">
                      {videos}
                    </span>
                    <span className="text-[15px] text-[var(--text-body)]">
                      UGC videos
                      <span className="text-[13px] text-[var(--text-muted)]">
                        {" "}
                        /mo
                      </span>
                    </span>
                  </div>
                  <p className="mt-2 text-[13px] leading-[1.45] text-[var(--text-muted)]">
                    ${monthly}/mo, the price of {videos} UGC videos at $
                    {UGC_VIDEO_RATE} each
                  </p>
                  <p className="mt-1 text-[13px] text-[var(--text-faint)]">
                    {yearly
                      ? `$${c.price.yearlyTotal}/year billed annually`
                      : "Billed monthly. Cancel anytime."}
                  </p>
                  <PlanEarningsBadge plan={c.key} className="mt-4" />
                </>
              ) : null}

              <ul className="mt-6 flex flex-1 flex-col gap-2.5 border-t border-[var(--glass-border)] pt-6 text-[13px] leading-[1.45] text-[var(--text-body)]">
                {PLAN_CARD_HIGHLIGHTS[c.key].map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check
                      className={cn(
                        "mt-px h-3.5 w-3.5 shrink-0",
                        c.key === "lite"
                          ? "text-[var(--text-faint)]"
                          : "text-[var(--color-primary)]",
                      )}
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <button
                onClick={c.onClick}
                disabled={action !== null}
                className={cn(
                  "relative mt-6 flex h-9 w-full items-center justify-center gap-2 rounded-md text-[13px] font-medium transition-colors duration-state ease-state",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--surface)]",
                  "disabled:pointer-events-none disabled:opacity-60",
                  "after:content-[''] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-1",
                  c.primary
                    ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
                    : "border border-[var(--border-strong)] text-[var(--text-body)] hover:bg-[var(--surface-hover)]",
                )}
              >
                {action === c.key ? (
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
                  c.cta
                )}
              </button>
            </div>
          );
        })}
      </div>

      {/* ── Full comparison ─────────────────────────────────────────── */}
      <div className="mt-10 overflow-hidden rounded-xl border border-[var(--glass-border)] bg-[var(--surface)]">
        <div className="grid grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
          <div className="border-b border-[var(--glass-border)] px-5 py-3 text-[12px] text-[var(--text-faint)]">
            Compare plans
          </div>
          {(["Lite", "Pro", "Max"] as const).map((label) => (
            <div
              key={label}
              className="border-b border-l border-[var(--glass-border)] px-3 py-3 text-center text-[12px] font-medium text-[var(--text-body)]"
            >
              {label}
            </div>
          ))}

          {PLAN_FEATURES.map((feature, i) => (
            <FeatureRow
              key={feature.name}
              feature={feature}
              last={i === PLAN_FEATURES.length - 1}
            />
          ))}
        </div>
      </div>

      <p className="mt-4 text-[13px] text-[var(--text-faint)]">
        You can upgrade or downgrade anytime from Settings.
      </p>
    </div>
  );
}

function Cell({ value, last }: { value: string | boolean; last: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center justify-center border-l border-[var(--glass-border)] px-3 py-3 text-center",
        last ? "" : "border-b",
      )}
    >
      {value === false ? (
        /* "Not in this plan" is a LABEL, not a failure — neutral, never the
           danger token (spec §2). */
        <X className="h-3.5 w-3.5 shrink-0 text-[var(--text-faint)]" />
      ) : value === true ? (
        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]" />
      ) : (
        <span className="text-[12px] leading-tight text-[var(--text-body)]">
          {value}
        </span>
      )}
    </div>
  );
}

function FeatureRow({
  feature,
  last,
}: {
  feature: PlanFeature;
  last: boolean;
}) {
  return (
    <>
      <div
        className={cn(
          "px-5 py-3 text-[13px] leading-[1.45] text-[var(--text-muted)]",
          last ? "" : "border-b border-[var(--glass-border)]",
        )}
      >
        {feature.name}
      </div>
      <Cell value={feature.lite} last={last} />
      <Cell value={feature.pro} last={last} />
      <Cell value={feature.max} last={last} />
    </>
  );
}
