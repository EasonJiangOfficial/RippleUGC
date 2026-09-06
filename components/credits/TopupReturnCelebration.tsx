"use client";

/**
 * The return leg of a Hyper Credits top-up. Mounted app-wide by `AppLayout`.
 *
 * ═══ WHY IT EXISTS ════════════════════════════════════════════════════════
 * `POST /api/credits/topup` sends Stripe a `success_url` of
 * `<NEXTAUTH_URL><back>?topup=success` (and `?topup=cancelled`). Until this
 * component landed, NOTHING in the app read `topup`: a creator paid real money,
 * came back to the page they left, and the app said nothing at all. The balance
 * in the nav had been fetched once on mount and did not move either, so the
 * only signal available to them was an unchanged number, which reads as
 * "it failed".
 *
 * ═══ WHY IT IS MOUNTED APP-WIDE AND NOT ON A PAGE ═════════════════════════
 * `back` is a SERVER-owned token map (`RETURN_PATHS`), and its whole purpose is
 * that a creator blocked in the planner returns to the planner rather than to a
 * generic page. It resolves to /posts/create today and `editing` is kept as a
 * legacy alias, but the map is designed to GROW: the next surface that sells a
 * top-up adds a key there, and a celebration living in one page component would
 * silently not fire for it. One mount next to `ToastWrapper` covers every entry
 * in that map, present and future, at the cost of one `URLSearchParams` read
 * per navigation on pages that will never have the param.
 *
 * ═══ THE RACE, WHICH IS THE POINT ═════════════════════════════════════════
 * Stripe redirects the BROWSER. The credits are posted by the WEBHOOK
 * (`app/api/stripe/webhook/route.ts`, `CREDIT_TOPUP_KIND`), a separate
 * server-to-server call. The two are not ordered, so all three of these are
 * normal and each gets its own honest answer:
 *
 *   • the credits are already there  → confirm them, with the real new balance
 *   • not there yet                  → say it is processing, name no number
 *   • still not there at the cap     → say it is taking longer and will arrive
 *
 * The third one NEVER says or implies the payment failed, because it did not.
 * The charge succeeded at Stripe and the webhook will land; the only thing that
 * has run out is our patience for watching.
 *
 * ⛔ IT GRANTS NOTHING. It reads `/api/credits/balance` and nothing else. The
 * browser is not, and must never become, the thing that adds credits.
 */
import { useEffect, useState } from "react";
import { Confetti } from "@/components/ui/Confetti";
import { useToast } from "@/lib/toast-context";
import { credits, type CreditBalanceView } from "./use-credit-balance";
import { notifyCreditsChanged } from "./credits-changed";
import { takeTopup } from "./topup-return";

/**
 * How long we watch for the webhook. 10 reads, 2s apart, so about 20 seconds
 * counting the first one that happens immediately.
 *
 * Stripe's `checkout.session.completed` normally arrives within a couple of
 * seconds, so most returns resolve on the FIRST read and never poll at all.
 * The cap exists because an unbounded poll on a page somebody has walked away
 * from is a request loop nobody stops, not because 20 seconds is a deadline
 * the payment has to meet. Past the cap the credits still arrive; we just stop
 * looking and say so.
 */
const POLL_ATTEMPTS = 10;
const POLL_INTERVAL_MS = 2000;

/**
 * The return being handled, held OUTSIDE React.
 *
 * ⚠️ THIS IS NOT A MICRO-OPTIMISATION. Without it the whole feature was dead
 * in development and one stray re-render away from dead in production, and it
 * looked exactly like "the toast never fires":
 *
 * The effect must strip `?topup` immediately, or a refresh re-fires the
 * celebration. But the success path then AWAITS a balance read. React's
 * StrictMode mounts, cleans up and re-mounts every effect in development — so
 * mount #1 stripped the param and was aborted mid-await by its own cleanup,
 * and mount #2 found no param and returned. Two mounts, zero toasts, and a
 * creator who just paid told nothing, which is the exact bug this component
 * exists to fix. Any remount at all (a changed `toast` identity, a parent
 * re-key) reproduces it.
 *
 * So the OUTCOME survives the remount instead of the URL having to. Mount #2
 * picks up where #1 was cut off and re-reads the balance, which is honest
 * because the balance is read fresh either way. Cleared the moment the return
 * is finished with, so it can never replay on a later navigation.
 *
 * The BASELINE lives here too: `takeTopup` deliberately clears its
 * `sessionStorage` record on read, so mount #2 would otherwise have lost the
 * pre-purchase number and been unable to tell "already credited" from
 * "not credited yet".
 */
let inFlight: { outcome: "success" | "cancelled"; baseline: number | null } | null = null;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The metered balance, or null for any answer that has no number in it. */
async function readBalance(): Promise<number | null> {
  try {
    // ⛔ Money path: never cached.
    const res = await fetch("/api/credits/balance", { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as CreditBalanceView;
    return body?.metered ? body.balanceCredits : null;
  } catch {
    return null;
  }
}

/**
 * Reads `?topup`, and STRIPS it before returning — the same
 * `history.replaceState` idiom the dashboard's `?upgraded` path uses, so a
 * refresh cannot re-fire the celebration.
 */
function claimReturn(): { outcome: "success" | "cancelled"; baseline: number | null } | null {
  const url = new URL(window.location.href);
  const outcome = url.searchParams.get("topup");
  if (outcome !== "success" && outcome !== "cancelled") return null;
  url.searchParams.delete("topup");
  window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  return { outcome, baseline: takeTopup()?.balanceBefore ?? null };
}

export function TopupReturnCelebration() {
  const toast = useToast();
  const [confetti, setConfetti] = useState(false);

  useEffect(() => {
    const claim = inFlight ?? claimReturn();
    if (!claim) return;
    inFlight = claim;

    if (claim.outcome === "cancelled") {
      inFlight = null;
      // Calm and neutral. They chose to back out; nothing went wrong and
      // nothing was charged.
      toast.info("Checkout cancelled. You have not been charged.");
      return;
    }

    // The pre-checkout balance this tab recorded on its way to Stripe. Absent
    // when the record is missing (another tab, site data blocked), in which
    // case the first read becomes the baseline instead.
    let baseline = claim.baseline;
    let stopped = false;
    let saidProcessing = false;

    void (async () => {
      for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
        if (attempt > 0) await wait(POLL_INTERVAL_MS);
        if (stopped) return;

        const now = await readBalance();
        if (stopped) return;

        if (now !== null) {
          if (baseline === null) baseline = now;
          else if (now > baseline) {
            inFlight = null;
            toast.success(
              `${credits(now - baseline)} added. Your balance is now ${credits(now)}.`,
            );
            setConfetti(true);
            // Every other mounted balance readout re-reads, so the nav agrees
            // with the number this toast just claimed.
            notifyCreditsChanged();
            return;
          }
        }

        if (!saidProcessing) {
          saidProcessing = true;
          // NO NUMBER HERE. The credits do not exist yet, and a figure we
          // cannot read off the balance is a figure we cannot back up.
          toast.info("Payment received. Your credits are being added now.");
        }
      }

      if (stopped) return;
      inFlight = null;
      // Not a failure, and it must never read as one.
      toast.info(
        "Payment received. Your credits are taking longer than usual to arrive and will appear shortly.",
      );
    })();

    return () => {
      // A remount resumes from `inFlight`; this only stops THIS run's loop.
      stopped = true;
    };
  }, [toast]);

  return <Confetti active={confetti} onComplete={() => setConfetti(false)} />;
}
