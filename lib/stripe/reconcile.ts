/**
 * Stripe reconciliation (post-mortem #11 — codex add-on).
 *
 * Daily reconciliation between local `User.*` state and Stripe's
 * source-of-truth. Walks every User with a non-null/non-sentinel
 * `stripeSubscriptionId`; fetches the subscription from Stripe; flags
 * any divergence (e.g. local plan="PRO" but Stripe sub is "canceled").
 *
 * Why this exists despite the webhook + idempotency log: the webhook
 * pipeline can still desync from Stripe under failure modes the
 * retry-on-failure policy doesn't cover —
 *   - A Stripe webhook delivery permanently fails (3 days of retries
 *     exhausted; Stripe gives up and stops delivering).
 *   - The webhook endpoint was misconfigured / down for a window
 *     longer than the 3-day retry budget.
 *   - A migration/bug caused a handler to silently no-op on an event
 *     (ack-on-failure misclassification, dropped switch case).
 *   - An admin manually toggled `User.plan` and forgot to mirror in Stripe.
 *
 * The reconciler does NOT auto-heal divergences. It records them as
 * `SystemAlert` rows with `STRIPE_RECONCILIATION_DIVERGENCE`, and an
 * admin acts on them (manual plan flip, force re-sync, refund, etc.).
 * Auto-heal is intentionally out of scope: a billing-state mismatch
 * usually has business context (refund pending, comped account) that
 * we don't want a cron to silently override.
 */
import Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { getStripe, planForPriceId } from "@/lib/stripe";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

export interface ReconciliationReport {
  scanned: number;
  divergent: number;
  diverged: Array<{ userId: string; reason: string }>;
}

/**
 * Map a Stripe subscription status to the local `User.plan` we expect.
 * Returns `null` for "transient" states (past_due, incomplete) where
 * either local state is acceptable — those are dunning windows and
 * we deliberately don't force a flip during them.
 *
 * Exported so the test suite can drive each branch without a Stripe
 * mock.
 */
export function expectedPlanFromStatus(
  status: Stripe.Subscription.Status,
  priceId?: string | null,
): "PRO" | "MAX" | "ULTRA" | "FREE" | null {
  switch (status) {
    case "active":
    case "trialing":
      return priceId ? planForPriceId(priceId) : "PRO";
    case "canceled":
    case "incomplete_expired":
      return "FREE";
    // past_due / unpaid / incomplete / paused are dunning/transient — the
    // webhook deliberately holds plan through these; the reconciler must
    // mirror that policy or it will spam alerts every day a card is
    // failing.
    case "past_due":
    case "unpaid":
    case "incomplete":
    case "paused":
      return null;
    default:
      return null;
  }
}

/**
 * One subscription id we treat as a non-Stripe sentinel — admin
 * overrides set this value to mark a manually-comped Pro user. The
 * reconciler skips these because Stripe has no record of the sub.
 */
const NON_STRIPE_SUBSCRIPTION_SENTINELS = new Set<string>([
  "admin-override",
]);

function isStripeSubscriptionId(value: string | null): boolean {
  if (!value) return false;
  if (NON_STRIPE_SUBSCRIPTION_SENTINELS.has(value)) return false;
  return value.startsWith("sub_");
}

/**
 * Run a one-pass reconciliation. Returns a summary report; per-user
 * divergences are also filed as SystemAlert rows so the admin UI
 * surfaces them.
 *
 * Best-effort: a single Stripe API failure on one user does NOT abort
 * the run — that user is recorded as a fetch failure and the loop
 * continues. This matters because the reconciler runs daily; an
 * intermittent 5xx from Stripe shouldn't black-hole the whole sweep.
 */
export async function runStripeReconciliation(): Promise<ReconciliationReport> {
  const stripe = getStripe();
  const report: ReconciliationReport = {
    scanned: 0,
    divergent: 0,
    diverged: [],
  };

  // Pull every user that claims to have a Stripe-managed subscription.
  // `startsWith` filters out null + admin sentinels at the SQL layer so
  // we don't waste a Stripe API call on rows we know to skip.
  const users = await prisma.user.findMany({
    where: {
      stripeSubscriptionId: { startsWith: "sub_" },
    },
    select: {
      id: true,
      plan: true,
      stripeCustomerId: true,
      stripeSubscriptionId: true,
    },
  });

  for (const user of users) {
    // Double-check the sentinel filter at the application layer — defends
    // against future sentinels added without a DB filter update.
    if (!isStripeSubscriptionId(user.stripeSubscriptionId)) {
      continue;
    }
    // ULTRA is operator-granted (apply-approved), never a self-serve Stripe
    // tier — an Ultra user with a legacy PRO/MAX sub would otherwise flag a
    // "divergence" every day. The webhook preserves ULTRA on renewals; the
    // reconciler mirrors that policy and skips.
    if (String(user.plan) === "ULTRA") {
      continue;
    }
    report.scanned += 1;

    let subscription: Stripe.Subscription;
    try {
      subscription = await stripe.subscriptions.retrieve(
        user.stripeSubscriptionId as string,
      );
    } catch (err) {
      // One user failing must not fail the whole run. Record an alert
      // (so the operator can investigate the specific user) and skip.
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.CRON_STRIPE_RECONCILIATION,
        code: ALERT_CODES.STRIPE_RECONCILIATION_FETCH_FAILED,
        message: `Failed to fetch Stripe subscription for user ${user.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
        entityType: "User",
        entityId: user.id,
        context: {
          stripeSubscriptionId: user.stripeSubscriptionId,
        },
      });
      continue;
    }

    const priceId = subscription.items?.data[0]?.price.id ?? null;
    const expected = expectedPlanFromStatus(subscription.status, priceId);
    if (expected === null) {
      // Transient/dunning state — neither plan is "wrong". Skip.
      continue;
    }

    if (expected !== user.plan) {
      const reason = `local plan=${user.plan} but Stripe status=${subscription.status} (expected ${expected})`;
      report.divergent += 1;
      report.diverged.push({ userId: user.id, reason });

      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_STRIPE_RECONCILIATION,
        code: ALERT_CODES.STRIPE_RECONCILIATION_DIVERGENCE,
        message: reason,
        entityType: "User",
        entityId: user.id,
        context: {
          localPlan: user.plan,
          stripeStatus: subscription.status,
          expectedPlan: expected,
          stripeSubscriptionId: user.stripeSubscriptionId,
        },
      });
    }
  }

  return report;
}
