/**
 * `POST /api/credits/topup` — buy a pack of Hyper Credits.
 *
 * Opens a one-time Stripe Checkout session for {@link CREDIT_TOPUP_PACK_CREDITS}
 * credits and returns its URL. NOTHING is credited here: the balance moves only
 * when the paid `checkout.session.completed` (or `async_payment_succeeded`)
 * webhook posts the `TOPUP` entry — see lib/stripe/credit-topup.ts. That split
 * is deliberate; a route that credited optimistically on session creation would
 * hand out credits for abandoned checkouts.
 *
 * ═══ Q8 — LITE NEVER BUYS CREDITS ═════════════════════════════════════════
 * "LITE isn't credit-metered at all" (owner spec Q8). A non-metered plan is
 * refused with 403 rather than sold a pack it can never spend. This mirrors
 * `/api/credits/balance`, which sends a LITE creator no numbers whatsoever, and
 * the two upsell buttons, which never render for them.
 *
 * ═══ ADMIN IS THE ONE UNMETERED PLAN THAT MAY BUY (2026-08-31) ════════════
 * ADMIN is unmetered because it is never CHARGED, not because it is outside
 * the product, and the owner has ruled twice that an admin must be able to buy
 * a pack (*"there should be a buy credits button that goes to a page where I
 * can buy credits"*). The blanket `!creditMetered` 403 turned that link into a
 * dead end — see the docblock of `GET /api/credits/packs`, which admits exactly
 * the same set so the list and the purchase can never disagree.
 *
 * ⚠️ THE GATE IS THE ONLY THING THIS CHANGED. Nothing about the money path
 * moves: the browser still sends a pack TOKEN, the server still resolves both
 * the Stripe price and the credit count from one closed-table entry, and the
 * webhook is still the only grantor.
 *
 * ═══ FAIL CLOSED ON MISSING CONFIG ════════════════════════════════════════
 * `STRIPE_CREDIT_TOPUP_PRICE_ID` must name a one-time Stripe price selling
 * exactly one pack. Unset ⇒ 503 + a CRITICAL alert, exactly like
 * `/api/stripe/checkout` does for a missing plan price. It is never a silent
 * no-op and never an empty price handed to Stripe.
 *
 * ═══ AND FAIL CLOSED PER *PACK*, NOT JUST ON THE DEFAULT ══════════════════
 * The same rule applies to every named pack. It did not, until 2026-08-08: a
 * `pack` token whose price env var was unset resolved to `null` and then fell
 * through `?? CREDIT_TOPUP_PACK_CREDITS` / `?? priceId` to the DEFAULT pack, so
 * pressing **Buy Studio** in a runtime that has no Studio price charged the
 * Starter price and credited 100 instead of 750. See `resolvePack`.
 */
import { NextRequest, NextResponse } from "next/server";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { CREDIT_PACKS } from "@/lib/credits/packs";
import { minimumSellablePackCents, packPriceLosesMoney } from "@/lib/credits/pack-floor";
import { isCreditExempt } from "@/lib/credits/debit";
import { TRIAL_UPGRADE_HREF } from "@/app/trial-copy";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import {
  CREDIT_TOPUP_KIND,
  CREDIT_TOPUP_PACK_CREDITS,
  creditTopupPriceId,
} from "@/lib/stripe/credit-topup";
import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";

/**
 * Where Stripe sends the creator back.
 *
 * A CLOSED MAP keyed by a short token, never a caller-supplied path. Somebody
 * buying credits from the edit-request block wants to land back where they were
 * blocked and send the request — but echoing a client-supplied `next` into
 * `success_url` puts an open-redirect surface on a money route for a two-page
 * problem. The client sends a token; the SERVER owns the URL.
 *
 * ⚠️ `editing` IS A LEGACY TOKEN AND NO LONGER NAMES ITS OWN PAGE. Owner,
 * 2026-08-08: "editing shouldnt be it's own page. this should be built into the
 * plan post flow and also the auto poster slideout when I click on a row." The
 * edit-request block now lives in the planner row slideout, so the surface a
 * blocked creator returns to IS /posts/create — the same place `create` names.
 *
 * It is kept rather than deleted because a browser tab holding the PREVIOUS
 * client bundle still sends `from: "editing"`, and an unknown token silently
 * falls back to `create` anyway — but a token that resolves by accident and a
 * token that resolves on purpose read identically at the call site, and only
 * one of them survives someone tightening `returnPath` to reject unknowns.
 *
 * ⚠️ NO QUERY STRINGS IN THESE VALUES. `success_url`/`cancel_url` append
 * `?topup=success|cancelled`; a path that already carried a `?` would produce a
 * URL with two of them.
 */
const RETURN_PATHS = {
  create: "/posts/create",
  editing: "/posts/create",
} as const;
type ReturnKey = keyof typeof RETURN_PATHS;

function returnPath(raw: unknown): string {
  return RETURN_PATHS[raw as ReturnKey] ?? RETURN_PATHS.create;
}

/**
 * Which pack the creator picked on /credits.
 *
 * Same rule as RETURN_PATHS and for the same reason: the client sends a TOKEN
 * and the SERVER resolves the Stripe price and the credit count. A route that
 * accepted a price id — or worse an amount — from the browser would let anyone
 * mint credits at a price of their choosing. Both halves (what Stripe charges,
 * what the webhook credits) are resolved here, together, from the same entry.
 *
 * ═══ THREE OUTCOMES, NOT TWO — AND THE THIRD ONE WAS A BUG ════════════════
 * This used to return `null` for BOTH "no such pack" and "that pack has no
 * Stripe price in this runtime", and the caller wrote
 * `picked?.credits ?? CREDIT_TOPUP_PACK_CREDITS` /
 * `picked?.priceId ?? priceId`. So a creator who pressed **Buy Studio** (750
 * credits) in a runtime with `STRIPE_CREDIT_PACK_STUDIO_PRICE_ID` unset was
 * charged the **Starter** price and credited **100**. The docblock above this
 * function asserted the opposite ("an unconfigured pack 503s … rather than
 * charging for one pack and crediting another") — the comment was right and the
 * code was wrong, which is the worst possible split.
 *
 * The fix is to make the three cases DISTINGUISHABLE at the call site:
 *   • `ABSENT`       — no `pack` key at all. A pre-/credits client bundle; the
 *                      single default pack is the correct answer and always was.
 *   • `UNKNOWN`      — a token that names no pack. A client bug or a hand-rolled
 *                      request: 400, and never a charge.
 *   • `UNCONFIGURED` — a real pack with no price id here: 503 + alert, exactly
 *                      like the unconfigured default. It is an operator gap.
 */
type PackResolution =
  | { kind: "ABSENT" }
  | { kind: "UNKNOWN" }
  | { kind: "UNCONFIGURED"; packId: string; envVar: string }
  | { kind: "RESOLVED"; packId: string; credits: number; priceId: string };

function resolvePack(raw: unknown): PackResolution {
  if (raw === undefined || raw === null) return { kind: "ABSENT" };
  const pack = CREDIT_PACKS.find((p) => p.id === raw);
  if (!pack) return { kind: "UNKNOWN" };
  const priceId = process.env[pack.priceEnvVar]?.trim();
  if (!priceId) {
    return { kind: "UNCONFIGURED", packId: pack.id, envVar: pack.priceEnvVar };
  }
  return { kind: "RESOLVED", packId: pack.id, credits: pack.credits, priceId };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const { userId, plan, creditMetered, trialFunded, error } =
    await requireCreatorWithPlan();
  if (error) return error;

  // Billing mutations are blocked while an admin is acting as this account.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // ═══ NO BUYING CREDITS ON THE TRIAL ═══════════════════════════════════════
  // Owner, 2026-08-31, verbatim: *"don't allow them to buy credits on trial. If
  // they try to, tell them to upgrade to one of the plans"*.
  //
  // ⚠️ THIS IS THE ENFORCEMENT. /credits hides the packs from a trialing
  // creator, and hiding is not a rule — this route is reachable with a fetch,
  // and it mints a Stripe Checkout session that really charges a card. So the
  // refusal is here, on the server, before any price is resolved and long
  // before Stripe is called.
  //
  // ⚠️ CHECKED BEFORE `creditMetered`, AND THAT ORDER IS THE WHOLE POINT.
  // Today a funded trial is NOT credit-metered, so it would already fall into
  // the 403 below — with the WRONG SENTENCE ("Your plan doesn't use credits"),
  // which tells a trialing creator nothing about what to do next. And the same
  // 2026-08-31 ruling funds the trial with real credits
  // (lib/credits/trial-grant.ts), which is exactly the change that could flip
  // `creditMetered` to true and drop the trial straight through to checkout.
  // Keying on `trialFunded` holds under both.
  // ═══ THE REFUSAL IS A REDIRECT, NOT A DEAD END (owner, 2026-08-31) ════════
  // Verbatim: *"For the trial period allow them to top up if they decide to
  // choose an upgraded plan. Obviously put them through the type form if they
  // haven't done it. If they have then just show the plan cards and how much it
  // costs compared to how much they'll make, depending on the information they
  // put in the form"*.
  //
  // The REFUSAL stands — a trial account may not mint a Checkout session — but
  // the creator is sent somewhere they can act instead of being told no. That
  // somewhere is `/pricing/decide`, which owns the whole upgrade flow: it runs
  // the typeform when there are no answers on file and shows the plan cards
  // against the creator's own projected earnings when there are. ⚠️ THAT
  // BRANCH IS DECIDED THERE, NOT HERE. This route knows nothing about typeform
  // answers, and a second copy of that decision is a second thing to get wrong.
  //
  // ⚠️ AND IT STOPS APPLYING THE MOMENT THEY UPGRADE. The condition is
  // `trialFunded`, which is false for any account with a real subscription, so
  // a creator who buys a plan comes straight back to a working top-up with no
  // flag to unset anywhere.
  if (trialFunded) {
    return NextResponse.json(
      {
        error:
          "Credit top-ups aren't part of the free trial. Pick a plan and top-ups unlock right away.",
        upgrade: true,
        upgradeHref: TRIAL_UPGRADE_HREF,
      },
      { status: 403 },
    );
  }

  // Trial-aware — see lib/editor/creator-session.ts. ADMIN is admitted on
  // purpose (see the docblock); LITE/FREE and a funded trial are not. A FULL
  // admin resolves to MAX and is unmetered (2026-10-12) — admitted by name,
  // matching GET /api/credits/packs so list and purchase cannot drift.
  if (!creditMetered && plan !== "ADMIN" && !(await isCreditExempt(userId))) {
    return NextResponse.json(
      { error: "Your plan doesn't use credits." },
      { status: 403 },
    );
  }

  const body = (await req.json().catch(() => null)) as
    | { from?: unknown; pack?: unknown }
    | null;
  const back = returnPath(body?.from);

  // A named pack from /credits overrides the single default pack. See
  // `resolvePack` — the three non-happy cases are deliberately NOT collapsed
  // into "fall back to the default", because that fallback charged one pack's
  // price and credited another pack's credits.
  const picked = resolvePack(body?.pack);

  if (picked.kind === "UNKNOWN") {
    // A client bug, not an operator gap: no alert, no charge, and a 400 rather
    // than a 503 so the two are distinguishable in the logs.
    return NextResponse.json({ error: "That credit pack doesn't exist." }, { status: 400 });
  }

  // The DEFAULT price is only required when no pack was named. A runtime that
  // has configured `studio` but not the default must still be able to sell
  // `studio`; requiring the default first would 503 a purchase it can fulfil.
  const defaultPriceId = picked.kind === "ABSENT" ? creditTopupPriceId() : null;

  if (picked.kind === "UNCONFIGURED" || (picked.kind === "ABSENT" && !defaultPriceId)) {
    const envVar =
      picked.kind === "UNCONFIGURED" ? picked.envVar : "STRIPE_CREDIT_TOPUP_PRICE_ID";
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_CREDITS_TOPUP,
      code: ALERT_CODES.STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED,
      message: `${envVar} is not set — that credit pack cannot be sold in this runtime`,
      context: {
        packId: picked.kind === "UNCONFIGURED" ? picked.packId : "starter",
        packCredits: CREDIT_TOPUP_PACK_CREDITS,
        envVar,
      },
    }).catch(() => {});
    return NextResponse.json(
      { error: "Credit top-ups aren't available yet. Please contact support." },
      { status: 503 },
    );
  }

  // ⚠️ BOTH HALVES COME FROM THE SAME RESOLUTION. What Stripe charges
  // (`packPriceId`) and what the webhook credits (`packCredits`) are read off
  // one object, so they cannot be independently defaulted — which is exactly
  // how the Buy-Studio-get-Starter bug happened.
  const packCredits = picked.kind === "RESOLVED" ? picked.credits : CREDIT_TOPUP_PACK_CREDITS;
  const packPriceId = picked.kind === "RESOLVED" ? picked.priceId : (defaultPriceId as string);

  try {
    // ⛔ NEVER SELL A PACK THE WEBHOOK WILL REFUSE TO CREDIT. The paid webhook
    // (lib/stripe/credit-topup.ts) refuses an amount below the editing floor
    // (lib/credits/pack-floor.ts), and by then the money is taken. Quantity is
    // 1 and the session allows no promotion code, so the charge IS this
    // price's unit_amount: checking it here means a paid pack always clears
    // the webhook's floor. A price with no fixed amount (customer-chosen or
    // tiered) cannot be checked up front, so it is refused too.
    const price = await stripe.prices.retrieve(packPriceId);
    const amount = typeof price.unit_amount === "number" ? price.unit_amount : null;
    if (amount === null || packPriceLosesMoney(packCredits, amount)) {
      const floorCents = minimumSellablePackCents(packCredits);
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.API_CREDITS_TOPUP,
        code: ALERT_CODES.STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED,
        message:
          `Credit pack price ${packPriceId} charges ${amount ?? "no fixed amount"}c for ` +
          `${packCredits} credits, below the ${floorCents}c editing floor — the webhook ` +
          `would not credit it, so it is not sold`,
        context: { packPriceId, packCredits, amountCents: amount, floorCents },
      }).catch(() => {});
      return NextResponse.json(
        { error: "Credit top-ups aren't available yet. Please contact support." },
        { status: 503 },
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, stripeCustomerId: true },
    });
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const customerId = await getOrCreateStripeCustomer(user);

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: "payment",
      // Quantity 1 of a fixed pack, and NO `adjustable_quantity`: the metadata
      // below is what the webhook credits, so the amount charged and the amount
      // credited must not be separately variable.
      line_items: [{ price: packPriceId, quantity: 1 }],
      // The ONLY linkage the webhook trusts — set here, server-side, never by
      // the browser (same rule as the portfolio payment's metadata.portfolioId).
      metadata: {
        kind: CREDIT_TOPUP_KIND,
        userId: user.id,
        credits: String(packCredits),
      },
      payment_intent_data: {
        metadata: { kind: CREDIT_TOPUP_KIND, userId: user.id },
      },
      success_url: `${process.env.NEXTAUTH_URL}${back}?topup=success`,
      cancel_url: `${process.env.NEXTAUTH_URL}${back}?topup=cancelled`,
    });

    return NextResponse.json({ url: session.url, credits: packCredits });
  } catch (err) {
    console.error("[credits/topup] failed to start top-up checkout:", err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_CREDITS_TOPUP,
      code: ALERT_CODES.STRIPE_CHECKOUT_FAILED,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      context: { userId, plan },
    }).catch(() => {});
    return NextResponse.json(
      { error: "Couldn't start the top-up. Please try again." },
      { status: 502 },
    );
  }
}
