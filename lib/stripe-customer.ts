/**
 * Resolve a Stripe customer id that is GUARANTEED to exist in the CURRENT
 * Stripe account/mode for a user — recreating one when the stored id is stale.
 *
 * The bug this fixes: checkout routes passed `user.stripeCustomerId` straight
 * into `checkout.sessions.create({ customer })`. When that id no longer exists
 * in the live account — the customer was deleted, or the id was minted under a
 * different key/mode (e.g. a leftover test-mode `cus_…`), or the Stripe account
 * was switched — Stripe throws `No such customer` (code `resource_missing`) and
 * the whole checkout fails with a generic "Could not start checkout". Only SOME
 * users hit it: exactly those carrying a stale id.
 *
 * This helper validates the stored id and transparently recreates + repersists
 * a fresh customer when it's missing/deleted, so a stale id self-heals on the
 * next checkout. Transient Stripe errors are rethrown so the caller surfaces a
 * 502 (never a silent duplicate or a swallowed outage).
 */
import { stripe } from "@/lib/stripe";
import { prisma } from "@/lib/prisma";

/** True for Stripe's "object does not exist" error (deleted / wrong mode). */
function isResourceMissing(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    "code" in err &&
    (err as { code?: string }).code === "resource_missing"
  );
}

export interface StripeCustomerUser {
  id: string;
  email: string;
  name: string | null;
  stripeCustomerId: string | null;
}

/**
 * Return a valid Stripe customer id for `user`, creating + persisting a new one
 * when the stored id is absent, deleted, or missing in the current account.
 * Throws on transient Stripe / DB errors.
 */
export async function getOrCreateStripeCustomer(
  user: StripeCustomerUser,
): Promise<string> {
  const existing = user.stripeCustomerId ?? undefined;
  if (existing) {
    try {
      const customer = await stripe.customers.retrieve(existing);
      // A live (non-deleted) customer is reusable as-is.
      if (!(customer as { deleted?: boolean }).deleted) return existing;
      // Deleted on Stripe → fall through and mint a fresh one.
    } catch (err) {
      // Only a genuinely-missing customer self-heals; a transient error
      // (network / 5xx) must surface so we don't mask an outage.
      if (!isResourceMissing(err)) throw err;
    }
  }

  // Idempotency key so two concurrent checkouts for the same user (both seeing
  // a missing/stale customer) can't each create a duplicate Stripe customer —
  // Stripe returns the same customer for a repeated key (Codex review).
  const customer = await stripe.customers.create(
    {
      email: user.email,
      name: user.name ?? undefined,
      metadata: { userId: user.id },
    },
    { idempotencyKey: `stripe-customer:${user.id}:${existing ?? "none"}` },
  );
  await prisma.user.update({
    where: { id: user.id },
    data: { stripeCustomerId: customer.id },
  });
  return customer.id;
}
