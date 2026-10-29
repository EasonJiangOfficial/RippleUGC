"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  COMMUNITY_FUNDING_ENDED_BODY,
  COMMUNITY_FUNDING_ENDED_HEADLINE,
  EXISTING_SUBSCRIBER_CREDIT_NOTE,
  FREE_PLAN_RETIRED_HEADLINE,
  TRIAL_ENDED_HEADLINE,
  V2_LOYALTY_EYEBROW,
  communityFundingEndingBody,
  communityFundingEndingHeadline,
  trialEndingBody,
  trialEndingHeadline,
  v2LoyaltyBody,
  v2LoyaltyFirstMonthNote,
} from "@/app/trial-copy";
import { useRouter, useSearchParams } from "next/navigation";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Toggle } from "@/components/ui/Toggle";
import { Table, type TableColumn } from "@/components/ui/Table";
import { TRIAL_GRANT_EDITS } from "@/lib/credits/trial-grant";
import { LEGACY_LITE_LIMITS } from "@/lib/plan-features";
import {
  PLAN_CARD_LINES,
  PLAN_CARD_TAGLINES,
  PRICING,
  formatPrice,
  ANNUAL_DISCOUNT_PERCENT_MAX,
  type SoldTier,
} from "@/lib/pricing-display";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { AlertCircle, Check, X } from "lucide-react";
import { signOut } from "next-auth/react";

type Interval = "monthly" | "yearly";
type Action = SoldTier | null;

/**
 * Forced pricing decision page (post-trial, and now post-free-plan-retirement).
 *
 * Trial users are on MAX during the trial. When it ends they must choose:
 * Keep Max (checkout), Downgrade to Pro (checkout), or step down to Lite
 * (checkout). Lite is a sold plan again (owner, 2026-10-23: *"make sure lite
 * plan is still a thing"*). The card is never charged until they pick a paid
 * tier. TrialGate routes
 * expired-trial users here and blocks the rest of the app until they decide.
 *
 * ═══ RIPPLE x LINEAR redesign ══════════════════════════════════════════════
 * Three filled blue buttons stood side by side here, which is spec §6 broken
 * three times over. Only ONE choice is being recommended — Max, the plan the
 * user is already on and the one the badge calls out — so Max keeps the filled
 * accent and Pro and Lite become neutral ghosts. Every button still fires
 * the same handler it did before.
 *
 * ⛔ THERE IS NO TYPEFORM HERE ANY MORE (owner, 2026-10-23: *"get rid of the
 * typeform thing and just show the pricing cards"*). The earnings questions,
 * their saved answers, the `earningsAnsweredAt` stamp and the per-user storage
 * scope went with it. The cards always render. The generic earnings badge
 * went too (it was built from the questionnaire's model).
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
 *
 * ═══ NO QUESTIONNAIRE, AND A VISIBLE LOG OUT (owner, 2026-10-23) ══════════
 * *"remove the typeform from everywhere"* and, stuck on this page after an
 * expired trial, *"allow me to log out"*. The cards show in every state, with
 * their generic content, and "Log out" sits top right in every state
 * (loading included). This route is shell-less, so without it a walled user
 * had no way off the page at all.
 */
export default function PricingDecidePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [interval, setInterval] = useState<Interval>("yearly");
  const [action, setAction] = useState<Action>(null);
  const [error, setError] = useState<string | null>(null);
  /** Where a refusal says to go next, when it says so (see `choosePaid`). */
  const [errorHref, setErrorHref] = useState<string | null>(null);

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
            if (!cancelled) router.replace("/auth/continue?next=%2Fdashboard%3Fupgraded%3Dtrue");
            return;
          }
        }
      } catch {
        /* retry */
      }
      if (cancelled) return;
      if (attempts >= maxAttempts) {
        router.replace("/auth/continue?next=%2Fdashboard%3Fupgraded%3Dtrue");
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
  const [trialOffer, setTrialOffer] = useState(false);
  const [startingTrial, setStartingTrial] = useState(false);
  const startTrial = async () => {
    setStartingTrial(true);
    setError(null);
    try {
      const res = await fetch("/api/pricing/decision/trial", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not start your trial.");
      window.location.href = "/auth/continue?next=%2Fdashboard";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start your trial.");
      setStartingTrial(false);
    }
  };

  /**
   * WHICH WALL IS THIS? THREE different cohorts are routed here and each one
   * is told a different true thing. See app/trial-copy.ts for all three.
   *
   *   "trial"      the 5 free videos are spent.       TRIAL_ENDED_HEADLINE
   *   "community"  somebody else was paying, and
   *                stopped.                    COMMUNITY_FUNDING_ENDED_HEADLINE
   *   "free"       a stored FREE plan, retired.  FREE_PLAN_RETIRED_HEADLINE
   *
   * `null` = not yet known (we render the loader rather than flash the wrong
   * sentence); a failed/blocked fetch resolves to `"trial"`, the status-quo
   * copy and by far the largest cohort, so a transient 500 never turns the
   * paywall into an error card.
   *
   * ⚠️ "community" IS CHECKED FIRST because it is the narrowest and the only
   * one whose members ALSO satisfy another branch: 23 of these accounts carry a
   * trial marker and would otherwise be told they posted five free videos,
   * which is not what happened to them.
   */
  const [cohort, setCohort] = useState<"trial" | "community" | "free" | null>(
    null,
  );

  /**
   * THE CUTOFF, for a community member who has NOT reached it yet — the ISO
   * `communityFundingEndsAt` from GET /api/user/plan, null for everybody else
   * including the same cohort after the date.
   *
   * ⚠️ IT PICKS THE TENSE, and that is the whole reason this page can now be
   * visited EARLY. `COMMUNITY_FUNDING_ENDED_*` says "has ended", which is false
   * to somebody who can still post today and would be the sentence that makes
   * them stop using access they still have. Non-null switches both lines to the
   * future tense and names the date.
   *
   * ⛔ IT IS NOT A WALL. `needsExpiredPlanDecision` (lib/plan-expiry.ts) is
   * untouched and still date-gated, so nothing about this drags anybody here
   * early; the banner links here, and they choose to come.
   */
  const [endsAt, setEndsAt] = useState<string | null>(null);

  /**
   * THE SAME TENSE SWITCH, FOR THE TRIAL COHORT — the ISO `trial.trialEndsAt`
   * off GET /api/user/plan, and ONLY when the server says the trial is still
   * running. Null for an expired trial and for every other cohort.
   *
   * ⚠️ IT PICKS THE TENSE, and it exists because the fix above was made for
   * the community cohort ALONE. `TRIAL_ENDED_HEADLINE` says "has ended", which
   * is false to a creator with seven days left — and they reach this page
   * without being dragged: the sidebar's trial branch links here and the URL
   * is typeable. Being told the trial is over and invited to pay is the one
   * sentence that makes somebody stop using access they still hold.
   *
   * Use the server's active entitlement flag, `trial.isTrialing`. Paid users
   * can retain a historical end date while `trialExpired` is false because
   * their subscription exempts them from the expiry wall. The date is display
   * only, after active trial entitlement is confirmed.
   *
   * ⛔ IT IS NOT A WALL either. `needsExpiredPlanDecision` is untouched;
   * nothing about this brings anybody here early.
   */
  const [trialEndsAt, setTrialEndsAt] = useState<string | null>(null);

  /**
   * Is this visit FORCED? False for the pre-cutoff cohort member who followed
   * the warning banner here of their own accord — and without an exit that
   * visitor is trapped on a page whose only other controls are three
   * checkouts. The walled user's exit is "Log out" (`logOut`, below).
   */
  const [walled, setWalled] = useState(true);

  /**
   * Does this visitor already hold a LIVE Stripe subscription?
   *
   * ⚠️ IT ONLY DRIVES COPY. The server decides what actually happens
   * (lib/stripe/live-plan-change.ts); this just makes sure a subscriber is
   * told where their money goes BEFORE they click, instead of finding out
   * from a card statement that never gets smaller. `false` until the payload
   * lands, so an unknown visitor is never shown a claim about their billing.
   */
  const [subscribed, setSubscribed] = useState(false);
  /**
   * A Lite subscriber from before 2026-10-23 keeps 3 UGC deals and 40 posts a
   * day on the OLD Lite price (owner, "1. A"). The Lite card below sells the
   * NEW Lite, so it tells them choosing it moves them to the new limits.
   */
  const [legacyLite, setLegacyLite] = useState(false);

  /**
   * ═══ THE PRE-V2 LOYALTY DISCOUNT — % OFF THE FIRST MONTH, OR NULL ═══════
   * Owner, 2026-09-01: *"make sure 30% first month shows up on the decision
   * screen for them"*.
   *
   * ⛔ THE NUMBER IS THE SERVER'S ANSWER, NOT A LOCAL DECISION. It arrives on
   * `v2LoyaltyPercentOff` from GET /api/user/plan, which resolves it from the
   * User row and the coupon env var through the SAME `v2LoyaltyOffer` the two
   * purchase routes re-run before they attach anything to Stripe. Nothing here
   * can make a visitor eligible, and there is no request field that could.
   *
   * ⚠️ NULL IS EVERY "NO" AT ONCE — not pre-V2, already claimed, or the coupon
   * env var unset. So an ineligible visitor gets no banner, no "0% off" and no
   * empty box: `null` renders NOTHING, and the whole page is behind the loader
   * until `cohort` lands in the same response, so there is no flash either.
   */
  const [loyaltyPercentOff, setLoyaltyPercentOff] = useState<number | null>(
    null,
  );

  useEffect(() => {
    // The ?status=success path renders its own full-page loader and then
    // navigates away — it never shows this copy, so don't make it wait.
    if (confirming) {
      setCohort("trial");
      return;
    }
    let cancelled = false;
    fetch("/api/user/plan", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (!data) return setCohort("trial");
        // Set only for a Creator Catalyst member whose comped access has
        // ended (lib/plan-expiry.ts). Absent on every other payload.
        setTrialOffer(data.creatorTrialOfferAvailable === true);
        setWalled(data.needsDecision !== false);
        setSubscribed(data.hasLiveSubscription === true);
        setLegacyLite(data.liteLegacyLimits === true);
        // Absent on every payload that is not an eligible pre-V2 account.
        setLoyaltyPercentOff(
          typeof data.v2LoyaltyPercentOff === "number"
            ? data.v2LoyaltyPercentOff
            : null,
        );
        // A cohort member BEFORE the cutoff. Set on the same field the banner
        // reads, so the two surfaces can never disagree about who is warned.
        if (typeof data.communityFundingEndsAt === "string") {
          setEndsAt(data.communityFundingEndsAt);
          return setCohort("community");
        }
        if (data.communityFunded) return setCohort("community");
        // Expiry-wall exemption is not active trial entitlement: paid creators
        // may keep a stale end date and still report trialExpired=false.
        setTrialEndsAt(
          data?.trial?.isTrialing === true && typeof data?.trial?.trialEndsAt === "string"
            ? data.trial.trialEndsAt
            : null,
        );
        setCohort(data?.trial?.trialEndsAt != null ? "trial" : "free");
      })
      .catch(() => {
        if (cancelled) return;
        setCohort("trial");
      });
    return () => {
      cancelled = true;
    };
  }, [confirming]);

  /**
   * The card CTAs ("Keep Max", "Downgrade to Pro", the "Your trial plan" badge)
   * all ASSERT a trial, so only the trial cohort may see them. A community
   * account was on comped Max, never on a trial plan, and the free cohort was
   * never on Max at all.
   */
  const hadTrial = cohort === "trial";

  const handleSignOut = useCallback(async () => {
    setSigningOut(true);
    try {
      await signOut({ callbackUrl: "/login" });
    } catch {
      // This is the walled user's only exit, so a failed sign-out must leave
      // it clickable rather than disabled until a reload.
      setSigningOut(false);
    }
  }, []);

  /**
   * THE WAY OFF THIS PAGE, in every state. Owner, 2026-10-23, stuck here after
   * an expired trial: *"allow me to log out"*. /pricing/decide renders without
   * the app shell, so the sidebar's Log Out is not here; this is.
   */
  const logOut = (
    <button
      type="button"
      onClick={handleSignOut}
      disabled={signingOut}
      className="pointer-events-auto shrink-0 whitespace-nowrap rounded-sm text-[13px] text-[var(--text-muted)] transition-colors duration-state ease-state hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:opacity-60"
    >
      Log out
    </button>
  );

  /**
   * The loader's veil (components/shadcn/ripple-overlay.ts) is appended to
   * <body> at z-index 60, above this page's own stacking context, so the
   * loading states portal their Log out to <body> at z-70. After mount only:
   * there is no <body> to portal into during the server render.
   *
   * Same column and inset as the loaded header (max-w-[1080px] px-6 under
   * py-12 sm:py-16), so Log out does not jump when the cards arrive.
   */
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const logOutOverLoader = mounted
    ? createPortal(
        <div className="pointer-events-none fixed inset-x-0 top-0 z-[70]">
          <div className="mx-auto flex w-full max-w-[1080px] justify-end px-6 pt-12 sm:pt-16">
            {logOut}
          </div>
        </div>,
        document.body,
      )
    : null;

  const choosePaid = useCallback(
    async (tier: SoldTier) => {
      setError(null);
      setErrorHref(null);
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
        // ⛔ NO SILENT BOUNCE. This used to `router.replace("/dashboard")` on
        // `error === "Already subscribed"`, and that is how the real blocker
        // stayed invisible: the three decision routes answered EVERY live
        // subscriber with that 409, so the whole still-subscribed merge-day
        // cohort clicked a plan, was thrown back to the dashboard with no
        // message, and stayed on the plan they wanted to leave. The routes no
        // longer refuse them (they change the plan in place), and a failure
        // now has to SAY something — a paywall that navigates away on error
        // is a paywall nobody can report a bug against.
        setError(data?.error || "Could not start checkout. Please try again.");
        // `nextHref` rides along on the one refusal that has somewhere to go:
        // a shortened commitment (yearly → monthly), which belongs to the
        // Stripe portal because only it shows the new price and start date.
        setErrorHref(typeof data?.nextHref === "string" ? data.nextHref : null);
        setAction(null);
      } catch {
        setError("Could not start checkout. Please try again.");
        setErrorHref(null);
        setAction(null);
      }
    },
    [interval],
  );

  if (confirming) {
    // variant="drop" is itself the full-page state (fixed inset-0 on the
    // themed ground), so it needs no centering wrapper of its own.
    return (
      <>
        <RippleLoader variant="drop" label="Confirming your subscription" />
        {logOutOverLoader}
      </>
    );
  }

  if (cohort === null) {
    return (
      <>
        <RippleLoader variant="drop" label="Loading your plan" />
        {logOutOverLoader}
      </>
    );
  }

  if (trialOffer) {
    return (
      <div className="w-full py-12 sm:py-16">
        <div className="mx-auto w-full max-w-[1080px] px-6">
          <div className="flex items-start justify-between gap-6">
            <h1 className="text-[32px] font-normal leading-tight text-[var(--text-primary)]">{trialEndsAt ? "Continue your free trial" : "Try Ripple free for 7 days"}</h1>
            {logOut}
          </div>
          <p className="mt-3 max-w-[620px] text-[15px] leading-relaxed text-[var(--text-muted)]">
            {trialEndsAt ? `Your trial runs until ${new Date(trialEndsAt).toLocaleDateString()}.` : `Full Max, with ${TRIAL_GRANT_EDITS} edited videos. No card needed.`}
          </p>
          {loyaltyPercentOff !== null && loyaltyPercentOff > 0 && (
            <div className="mt-5 inline-block max-w-full rounded-md border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2">
              <p className="text-[13px] font-semibold text-[var(--text-primary)]">Creator Catalyst · {loyaltyPercentOff}% off your first month after the trial</p>
              <p className="mt-1 text-[13px] text-[var(--text-muted)]">Applies to monthly plans.</p>
            </div>
          )}
          {subscribed && <p className="mt-3 text-sm text-[var(--text-muted)]">Starting this trial does not change your current subscription billing. When you choose a new plan, unused paid time is credited toward it.</p>}
        </div>
        <div className="mx-auto mt-8 w-full max-w-[1080px] space-y-4 px-6">
          <button type="button" disabled={startingTrial} onClick={startTrial} className="rounded-md bg-[var(--accent-fill)] px-6 py-3 text-sm font-semibold text-[var(--accent-fill-label)] disabled:opacity-50">
            {startingTrial ? "Opening your trial…" : trialEndsAt ? "Continue free trial" : "Start my free trial"}
          </button>
          <button type="button" onClick={() => setTrialOffer(false)} className="block text-sm text-[var(--text-muted)] underline">Choose a paid plan instead</button>
          {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
        </div>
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
      badge: "",
      cta: hadTrial ? "Downgrade to Lite" : "Choose Lite",
      onClick: () => choosePaid("lite"),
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
      /** The ONE filled accent on this view (spec §6). */
      primary: true,
    },
  ] satisfies ReadonlyArray<{ key: SoldTier; [k: string]: unknown }>;

  const yearly = interval === "yearly";

  /**
   * The discount as it applies to WHAT IS ON SCREEN.
   *
   * ⚠️ MONTHLY ONLY, AND THE SERVER AGREES. The Stripe coupon is
   * `duration: "once"`, which means one INVOICE — on a yearly plan that invoice
   * is the whole year, so 30% off would be twelve months, not one. Both
   * purchase paths refuse to attach it on `yearly`, so showing it here while
   * the toggle says Yearly would advertise a discount checkout would not apply.
   */
  const loyalty = yearly ? null : loyaltyPercentOff;

  return (
    <div className="w-full py-12 sm:py-16">
      <div className="mx-auto w-full max-w-[1080px] px-6">
        {/* ── One focal heading, left-aligned; Log out top right ──────── */}
        <div className="flex items-start justify-between gap-6">
        <div className="max-w-[620px]">
          <p className="text-[13px] text-[var(--color-warning)]">
            {cohort === "community"
              ? endsAt
                ? communityFundingEndingHeadline(new Date(endsAt))
                : COMMUNITY_FUNDING_ENDED_HEADLINE
              : hadTrial
                ? trialEndsAt
                  ? trialEndingHeadline(new Date(trialEndsAt))
                  : TRIAL_ENDED_HEADLINE
                : FREE_PLAN_RETIRED_HEADLINE}
          </p>
          <h1 className="mt-3 text-[32px] font-normal leading-[1.13] tracking-[-0.022em] text-[var(--text-primary)]">
            Choose your plan
          </h1>
          <p className="mt-3 text-[15px] leading-[1.6] tracking-[-0.011em] text-[var(--text-muted)]">
            {cohort === "community"
              ? endsAt
                ? communityFundingEndingBody(new Date(endsAt))
                : COMMUNITY_FUNDING_ENDED_BODY
              : hadTrial
                ? trialEndsAt
                  ? trialEndingBody(new Date(trialEndsAt))
                  : "You've been on Max during your trial. Keep it, step down to Pro, or step down to Lite."
                : "Pick the plan you want to post on. Lite, Pro and Max all post to your accounts."}{" "}
            <span className="text-[var(--text-body)]">
              No charge until you pick a paid plan.
            </span>
          </p>
          {/* THE WAY BACK, for a visit nobody forced. Only rendered when the app
            is not actually gated, so the walled user still has no exit that
            would bounce them straight back here. */}
          {!walled && (
            <Link
              href="/dashboard"
              className="mt-4 inline-block text-[13px] text-[var(--link)] underline underline-offset-2"
            >
              Not now, back to my dashboard
            </Link>
          )}
        </div>
        {logOut}
        </div>

        {/* ── THE PRE-V2 LOYALTY DISCOUNT ──────────────────────────────
          Above the cards, because it changes the price ON them, and a saving
          discovered under a table is a saving nobody read. Rendered only when
          the server said yes AND the monthly toggle is showing — see `loyalty`.
          A neutral surface, not the success token: a discount is a LABEL, not
          state (spec §6), and this page's one accent belongs to the Max CTA. */}
        {loyalty ? (
          <div className="mt-6 max-w-[720px] rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] p-4">
            <p className="text-[13px] font-medium text-[var(--text-primary)]">
              {V2_LOYALTY_EYEBROW}
            </p>
            <p className="mt-1.5 text-[13px] leading-[1.6] text-[var(--text-muted)]">
              {v2LoyaltyBody(loyalty)}
            </p>
          </div>
        ) : null}

        {error && (
          <div className="mt-6 flex max-w-[620px] items-start gap-2 rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] p-2.5 text-[13px] leading-[1.45] text-[var(--color-danger)]">
            <AlertCircle size={15} className="mt-[1px] shrink-0" />
            <p>
              {error}
              {errorHref ? (
                <>
                  {" "}
                  <Link
                    href={errorHref}
                    className="underline underline-offset-2"
                  >
                    Go to billing
                  </Link>
                </>
              ) : null}
            </p>
          </div>
        )}
      </div>

      {/* The payment: the billing toggle and the three choices. */}
      <div className="mx-auto w-full max-w-[1080px] px-6">
          {/* ── Billing interval ────────────────────────────────────────── */}
          <div className="mt-8 flex items-center gap-3">
            <span
              className={cn(
                "text-[13px] transition-colors duration-state ease-state",
                yearly
                  ? "text-[var(--text-muted)]"
                  : "text-[var(--text-primary)]",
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
                yearly
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-muted)]",
              )}
            >
              Yearly
            </span>
            {/* Neutral, not the success token: a discount label is a LABEL, not
            state (spec §2). */}
            {/* Reads off the exported max (ANNUAL_DISCOUNT_PERCENT in
            lib/pricing-display.ts), never a literal, so it cannot drift. */}
            <span className="text-[13px] text-[var(--text-faint)]">
              Save up to {ANNUAL_DISCOUNT_PERCENT_MAX}%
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
                  {/* Two lines reserved at md+, so a one-line tagline (Lite)
                      does not lift its price and list above Pro and Max. */}
                  <p className="mt-1.5 text-[13px] leading-[1.45] text-[var(--text-muted)] md:min-h-[2.9em]">
                    {PLAN_CARD_TAGLINES[c.key]}
                  </p>

                  {c.price ? (
                    <>
                      {/* ⛳ THE BIG NUMBER IS THE PRICE. Owner, 2026-09-04:
                          *"Honestly instead of framing it as charging per UGC
                          video, just use the actual price because if they
                          filled out the form they can see the potential
                          earnings they have."* Same composition as
                          app/LandingClient.tsx: `$` + `formatPrice(interval
                          price)` at the headline size, the "/mo" unit beside
                          it, the billing line under it. Sizes stay this page's
                          own tokens (44px / font-medium, the RIPPLE x LINEAR
                          spec) rather than the landing's `text-5xl
                          font-extrabold` — one framing, each surface's scale.

                          ⚠️ THE HONEST COMPARISON IS ALREADY ON THIS CARD. The
                          deleted line ("the price of N UGC videos at $25 each")
                          was false in all six tier x interval cases — it
                          rounded, so it claimed $349 = 14 x $25 = $350 and
                          $119 = 5 x $25 = $125. (The earnings badge that sat
                          under it went with the questionnaire, 2026-10-23.)

                          `dir="ltr"` keeps the `$` in front of the figure in
                          RTL locales; `formatPrice` keeps a future $107.50 from
                          rendering as "107.5". */}
                      <div
                        className="mt-6 flex items-baseline gap-2"
                        dir="ltr"
                      >
                        <span className="nums text-[44px] font-medium leading-none tracking-[-0.022em] text-[var(--text-primary)]">
                          ${formatPrice(monthly)}
                        </span>
                        <span className="text-[15px] text-[var(--text-body)]">
                          /mo
                        </span>
                      </div>
                      {/* Both numbers, together, so nobody is surprised by month
                      two. `formatPrice` keeps 69.3 from rendering as a
                      one-decimal price. */}
                      {loyalty ? (
                        <p className="mt-2 text-[13px] leading-[1.45] text-[var(--text-primary)]">
                          {v2LoyaltyFirstMonthNote(
                            formatPrice(
                              Math.round(monthly * (100 - loyalty)) / 100,
                            ),
                            formatPrice(monthly),
                          )}
                        </p>
                      ) : null}
                      {/* `mt-2`, not `mt-1`: with no loyalty line above it this
                          hangs straight off the 44px price, and it keeps the
                          same gap the card had under its old headline.
                          `toLocaleString` so "$1,428" does not read as "$1428"
                          a line below a formatted price. */}
                      <p className="mt-2 text-[13px] text-[var(--text-faint)]">
                        {yearly
                          ? `$${c.price.yearlyTotal.toLocaleString("en-US")}/year billed annually`
                          : "Billed monthly. Cancel anytime."}
                      </p>
                    </>
                  ) : null}

                  <p className="mt-6 border-t border-[var(--glass-border)] pt-6 text-[13px] font-medium text-[var(--text-primary)]">
                    What you get
                  </p>
                  <ul className="mt-2 flex flex-col gap-2.5 text-[13px] leading-[1.45] text-[var(--text-body)]">
                    {PLAN_CARD_LINES[c.key].get.map((item) => (
                      <li key={item} className="flex items-start gap-2.5">
                        <Check className="mt-px h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                  {c.key === "lite" && legacyLite ? (
                    <p
                      data-testid="decide-lite-legacy-note"
                      className="mt-3 text-[13px] leading-[1.45] text-[var(--text-muted)]"
                    >
                      Your current Lite plan keeps {LEGACY_LITE_LIMITS.campaigns} UGC deals and{" "}
                      {LEGACY_LITE_LIMITS.postsPerDay} posts a day. Choosing Lite here moves you to these new limits.
                    </p>
                  ) : null}

                  {PLAN_CARD_LINES[c.key].not.length > 0 ? (
                    <div className="mt-4 border-t border-[var(--glass-border)] pt-4">
                      <p className="text-[13px] font-medium text-[var(--text-muted)]">
                        Not included
                      </p>
                      <ul className="mt-2 flex flex-col gap-2.5 text-[13px] leading-[1.45] text-[var(--text-muted)]">
                        {PLAN_CARD_LINES[c.key].not.map((item) => (
                          <li key={item} className="flex items-start gap-2.5">
                            <X className="mt-px h-3.5 w-3.5 shrink-0 text-[var(--text-faint)]" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {/* Pushes the CTA to the card's foot so all three line up. */}
                  <div aria-hidden className="grow" />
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

          {/* ── WHAT A STEP DOWN DOES TO MONEY ALREADY PAID ───────────────
          Under the cards, not inside a per-button confirm step. Two reasons:
          this is the one screen the merge-day cohort has to get through, and
          an extra click on it is friction on a paywall; and the sentence is
          something to read BEFORE choosing, not an obstacle placed after the
          choice is made. Only a live subscriber sees it — it is a claim about
          THEIR billing and would be false to anyone else. */}
          {subscribed && (
            <p className="mt-4 max-w-[720px] text-[13px] leading-[1.6] text-[var(--text-muted)]">
              {EXISTING_SUBSCRIBER_CREDIT_NOTE}
            </p>
          )}

          {/* ⬅️ THE FULL COMPARISON GRID IS GONE (2026-10-21). It restated
              every figure the cards above already print (owner, 2026-10-20:
              *"dont have ui repeating same info multiple times"*), so the
              cards ARE the comparison. */}
          <p className="mt-4 text-[13px] text-[var(--text-faint)]">
            You can upgrade or downgrade anytime from Settings.
          </p>
      </div>
    </div>
  );
}
