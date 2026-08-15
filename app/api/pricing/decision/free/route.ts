/**
 * POST /api/pricing/decision/free
 *
 * Trial-end pricing decision — **DECLINE**. "I don't want a paid plan."
 *
 * ═══ WHY THIS ROUTE STILL EXISTS AFTER FREE STOPPED BEING SOLD ═════════════
 * As of 2026-07-31 the tiers on SALE are Lite / Pro / Max and there is no $0
 * tier on the pricing surfaces. That did NOT make this route dead, and deleting
 * it would have been the wrong move: FREE is still a real, load-bearing
 * INTERNAL state — spec Q17 calls it a "computed terminal state (lapsed trial /
 * coaching / Stripe lapse), NOT a purchasable tier" — and a user whose trial
 * ended must be able to say "no thanks" without being trapped behind the
 * `/pricing/decide` gate forever.
 *
 * So the route's BEHAVIOUR is unchanged (it writes plan=FREE and records the
 * decision) and only its MEANING moved: it is no longer "downgrade me to the
 * Free product", it is "record that I declined". FREE means no active
 * subscription, which means no access — exactly what a lapsed trial already
 * resolved to before today. This is the same terminal state a non-payer reaches
 * on their own; there is no new path and no migration of anybody.
 *
 * ═══ IT HAS NO IN-APP CALLER, AND IS STILL NOT DEAD ════════════════════════
 * The decline link was removed from /pricing/decide (owner, 2026-08-11 — see
 * that page's own header), so a tree-wide grep finds no `fetch()` of this path:
 * the only two hits under app/ are a COMMENT in app/pricing/decide/page.tsx and
 * a stale string assertion in app/__tests__/landing-pricing-lite-tier.test.ts
 * that passes off that comment. Deleting the route was still the wrong call:
 * it is a live, session-authenticated POST endpoint, so "no caller in our UI"
 * is not "unreachable" — it is "reachable only by people we are not looking
 * at". An unguarded billing mutation with no UI in front of it is the more
 * dangerous shape, not the safer one. It is guarded below instead.
 *
 * ⚠️ DO NOT re-point this at LITE as an "auto-enrol the decliner" convenience.
 * That would charge a card the owner's decision says is never charged
 * ("nobody is auto-charged"). Selling Lite is /api/pricing/decision/lite, and
 * it goes through Stripe Checkout with the user's explicit consent.
 *
 * The client copy that calls this is a plain-text decline link on
 * /pricing/decide, deliberately NOT a fourth pricing card — a card would put a
 * $0 option back on a surface that must not display one.
 *
 * Only callable by a user who is actually due a trial decision — this is not
 * a general "downgrade" endpoint and must not strip Pro from a paying user.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import {
  MANAGED_CREATOR_SELECT,
  isVaManagedCreator,
} from "@/lib/va/managed-creator";
import { needsTrialDecision } from "@/lib/trial-gate";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { demoteUltraDriveFolders } from "@/lib/drive/demote-ultra-folders";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // GUARDRAIL: this cancels a Stripe subscription (billing mutation) — blocked
  // while an admin is logged in as this account (admin act-as).
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      plan: true,
      stripeSubscriptionId: true,
      trialEndsAt: true,
      trialDecisionMade: true,
      ...MANAGED_CREATOR_SELECT,
    },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // A MANAGED (rostered) creator is done-for-you — never self-serve. Owner
  // directive (2026-07-10), originally phrased against the ULTRA tier: a managed
  // creator may be downgraded ONLY from the admin side. Self-downgrading here
  // would strand their in-production content. Refuse BEFORE any mutation — no
  // Stripe cancel, no plan write — with a non-leaking message that routes the
  // creator to their operator rather than a raw error.
  //
  // Spec Q17 deleted the tier; MEMBERSHIP carries the directive, because "their
  // content is in production with staff" is what it was ever really about. See
  // lib/va/managed-creator.ts.
  //
  // Capture this BEFORE the refusal so the type isn't narrowed away — the
  // fail-closed backfill wiring below reuses it (always false once a managed
  // creator is refused, but retained as defence-in-depth; see the transaction).
  const isManaged = isVaManagedCreator(user);
  if (isManaged) {
    return NextResponse.json(
      {
        error:
          "Your plan is managed by your RippleUGC operator and can't be changed here. Please contact your operator to make changes to your plan.",
      },
      { status: 409 },
    );
  }

  // ⚠️ A REAL STRIPE SUBSCRIPTION IS REFUSED OUTRIGHT — BEFORE ANY MUTATION.
  //
  // This is the header's "must not strip Pro from a paying user", enforced
  // instead of stated. The check BELOW cannot do it: it is guarded by
  // `!user.trialDecisionMade`, and a user who CONVERTED to a paid plan has
  // `trialDecisionMade = true` — so the whole condition was false, a live
  // customer fell straight through, and the route cancelled their subscription,
  // set them FREE, and left `needsFreePlanUpgrade` walling them at
  // /pricing/decide. It hit precisely the people who had already paid.
  //
  // Nothing legitimate is lost: `needsTrialDecision` returns false for ANY
  // truthy `stripeSubscriptionId`, so a real subscriber is never owed a trial
  // decision in the first place — there is no path where a `sub_…` holder
  // should be declining one here. Cancelling belongs to the billing surfaces
  // (the Stripe portal / the webhook), which is why the local
  // `cancelStripeSubscription` call this replaces is gone rather than merely
  // unreachable: an irreversible cancellation must not sit behind a guard one
  // future edit could re-open.
  if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
    return NextResponse.json(
      {
        error:
          "You have an active subscription. Manage or cancel it from billing — this page can't change a paid plan.",
      },
      { status: 409 },
    );
  }

  // Idempotent: a user who already decided just gets a no-op success.
  if (!user.trialDecisionMade && !needsTrialDecision(user)) {
    // Not actually due a decision (e.g. trial still active, or a paid
    // subscriber) — refuse rather than silently downgrade a valid plan.
    return NextResponse.json(
      { error: "No pending trial decision for this account." },
      { status: 409 },
    );
  }

  // MANAGED → FREE is a fail-closed trigger: in the SAME transaction as the plan
  // write, backfill the creator's legacy drive-watch folders so a `folderId`
  // still pointing at the RAW inbox can never be auto-imported.
  //
  // DEFENCE-IN-DEPTH: a managed creator is refused above, so `demotedFromUltra`
  // is always false here and this backfill never runs today. It is retained (per
  // #751) so that if the refusal is ever removed, the plan write here would
  // STILL atomically remediate the folders. Do NOT delete it as "dead code".
  const demotedFromUltra = isManaged;
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId! },
      data: {
        plan: "FREE",
        trialDecisionMade: true,
        stripeSubscriptionId: null,
        stripePriceId: null,
        // Cleared with the price id — see the webhook's deactivatePro.
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        planExpiresAt: null,
      },
    });
    if (demotedFromUltra) {
      await demoteUltraDriveFolders(tx, userId!);
    }
  });

  // TOMBSTONE (2026-08-08): a `connectedAccount.updateMany({ autoWarmup: false })`
  // ran here, mirroring the Stripe-driven downgrade path in lib/plan.ts — auto
  // warmup was a Pro-only feature and a downgrade to FREE had to disable it on
  // every account. The column went with the in-app warmup product.

  return NextResponse.json({ ok: true, plan: "FREE" });
}

export const POST = routeHandler("pricing/decision/free POST", postHandler);
