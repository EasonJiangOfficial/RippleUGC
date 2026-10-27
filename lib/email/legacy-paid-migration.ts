import type Stripe from "stripe";
import { LEGACY_MIGRATION_KEY, LEGACY_MIGRATION_END_KEY, LEGACY_PAID_MIGRATION } from "@/lib/stripe/legacy-paid-migration";
import { emailButton, emailHeading, emailParagraph, emailShell } from "./brand";
import { appUrl } from "./app-url";
import { escapeHtml } from "./video-card";
export const LEGACY_RESUBSCRIBE_PREFIX = "legacy-resubscribe:";
export function legacyMigrationEnded(sub: Stripe.Subscription, now = Date.now()): number | null {
  const end = Number(sub.metadata?.[LEGACY_MIGRATION_END_KEY]);
  return sub.metadata?.[LEGACY_MIGRATION_KEY] === LEGACY_PAID_MIGRATION && sub.status === "canceled" &&
    Number.isSafeInteger(end) && end > 0 && end * 1000 <= now && sub.ended_at === end ? end : null;
}
export function renderLegacyResubscribeEmail() {
  return {
    subject: "Choose your next Ripple plan",
    html: emailShell([
      emailHeading("Your prepaid Ripple period has ended"),
      emailParagraph("Choose a current plan to keep using Ripple. Pro is $69/month or $588/year. Max is $99/month or $948/year."),
      emailParagraph("You will see the price before you confirm. Your existing content and purchased credits stay in your account."),
      emailButton(escapeHtml(`${appUrl()}/pricing/decide`), "Choose a plan"),
    ].join("")),
  };
}
/** Called after matching-subscription deactivation; enqueue failure retries the webhook. */
export async function enqueueLegacyResubscribeNotice(sub: Stripe.Subscription) {
  const end = legacyMigrationEnded(sub);
  if (!end) return;
  const { prisma } = await import("@/lib/prisma");
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const user = await prisma.user.findUnique({ where: { stripeCustomerId: customerId }, select: { id: true, email: true, plan: true, stripeSubscriptionId: true } });
  if (!user || user.plan !== "FREE" || user.stripeSubscriptionId) return;
  const { enqueueEmail } = await import("./outbox");
  const rendered = renderLegacyResubscribeEmail();
  await enqueueEmail({ messageKey: `${LEGACY_RESUBSCRIBE_PREFIX}${user.id}:${sub.id}:${end}`, to: user.email, ...rendered });
}
/** Delivery-time read prevents delayed outbox rows nagging someone who resubscribed. */
async function eligibleLegacyUser(messageKey: string, to: string) {
  const parts = messageKey.slice(LEGACY_RESUBSCRIBE_PREFIX.length).split(":");
  if (!messageKey.startsWith(LEGACY_RESUBSCRIBE_PREFIX) || parts.length !== 3) return false;
  const [userId, subscriptionId, end] = parts;
  if (!userId || !subscriptionId.startsWith("sub_") || !/^\d+$/.test(end)) return false;
  const { prisma } = await import("@/lib/prisma");
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, plan: true, stripeSubscriptionId: true, stripeCustomerId: true } });
  if (!user || user.plan !== "FREE" || user.stripeSubscriptionId || !user.stripeCustomerId || user.email.toLowerCase() !== to.toLowerCase()) return false;
  return { user, subscriptionId, end };
}
/** Web-side read only. Never falls back to another HTTP request. */
export async function legacyResubscribeDirectEligibility(messageKey: string, to: string): Promise<boolean> {
  const context = await eligibleLegacyUser(messageKey, to);
  if (!context) return false;
  const { user, subscriptionId, end } = context;
  const { getStripe } = await import("@/lib/stripe");
  const stripe = getStripe();
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  if (customerId !== user.stripeCustomerId || legacyMigrationEnded(sub) !== Number(end)) return false;
  // A lost activation webhook must not produce a stale notice either.
  const current = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 100 });
  return !current.has_more && current.data.every(s => s.status === "canceled" || s.status === "incomplete_expired");
}

/** Keyless housekeeping workers delegate only this read to the authenticated app. */
export async function legacyResubscribeStillEligible(messageKey: string, to: string): Promise<boolean> {
  if (process.env.STRIPE_SECRET_KEY) return legacyResubscribeDirectEligibility(messageKey, to);
  if (!await eligibleLegacyUser(messageKey, to)) return false;
  const { fetchLegacyEligibility } = await import("@/lib/auth/legacy-resubscribe-request");
  return fetchLegacyEligibility(messageKey, to);
}
