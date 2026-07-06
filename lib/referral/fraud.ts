/**
 * Referral fraud detection — signup IP matching, payment-method fingerprinting,
 * and Rewardful-style suspicious flags for manual review.
 */
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { getReferralProgramSettings } from "@/lib/referral/settings";

export interface FraudEvaluation {
  blocked: boolean;
  reason?: string;
  suspicious: boolean;
  flags: string[];
}

function attributionWindowStart(windowDays: number): Date {
  return new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
}

/** Latest CLICKED attribution for a code within the attribution window. */
export async function findLinkedClickForCode(
  referralCodeId: string,
): Promise<{ id: string; ipHash: string | null } | null> {
  const settings = await getReferralProgramSettings();
  const windowStart = attributionWindowStart(settings.attributionWindowDays);

  return prisma.referralAttribution.findFirst({
    where: {
      referralCodeId,
      status: "CLICKED",
      clickedAt: { gte: windowStart },
    },
    orderBy: { clickedAt: "desc" },
    select: { id: true, ipHash: true },
  });
}

/**
 * Signup-time fraud checks. Self-referral is handled by the caller.
 * Hard-blocks same-IP (linked click or any recent click from referrer).
 */
export async function evaluateSignupFraud({
  referrerId,
  referralCodeId,
  signupIpHash,
}: {
  referrerId: string;
  referralCodeId: string;
  signupIpHash?: string;
}): Promise<FraudEvaluation> {
  const settings = await getReferralProgramSettings();
  const windowStart = attributionWindowStart(settings.attributionWindowDays);
  const flags: string[] = [];

  const linkedClick = await findLinkedClickForCode(referralCodeId);

  if (!signupIpHash) {
    flags.push("missing_signup_ip");
    if (!linkedClick) flags.push("no_linked_click");
    return { blocked: false, suspicious: true, flags };
  }

  if (linkedClick?.ipHash && signupIpHash === linkedClick.ipHash) {
    return {
      blocked: true,
      reason: "same_ip",
      suspicious: false,
      flags: ["same_ip"],
    };
  }

  const sameIpClick = await prisma.referralAttribution.findFirst({
    where: {
      referrerId,
      status: "CLICKED",
      clickedAt: { gte: windowStart },
      ipHash: signupIpHash,
    },
    select: { id: true },
  });

  if (sameIpClick) {
    return {
      blocked: true,
      reason: "same_ip",
      suspicious: false,
      flags: ["same_ip"],
    };
  }

  if (!linkedClick) {
    flags.push("no_linked_click");
    return { blocked: false, suspicious: true, flags };
  }

  return { blocked: false, suspicious: false, flags };
}

function cardFingerprintFromPaymentMethod(
  pm: Stripe.PaymentMethod | string | null | undefined,
): string | null {
  if (!pm || typeof pm === "string") return null;
  if (pm.type === "card" && pm.card?.fingerprint) {
    return pm.card.fingerprint;
  }
  return null;
}

/** Card fingerprint via the customer's default payment method. */
export async function getPaymentMethodFingerprintFromCustomer(
  stripe: Stripe,
  customerId: string,
): Promise<string | null> {
  const customer = await stripe.customers.retrieve(customerId, {
    expand: ["invoice_settings.default_payment_method"],
  });
  if (customer.deleted) return null;

  const defaultPm = customer.invoice_settings?.default_payment_method;
  const fromDefault = cardFingerprintFromPaymentMethod(
    defaultPm as Stripe.PaymentMethod | string | null | undefined,
  );
  if (fromDefault) return fromDefault;

  const methods = await stripe.paymentMethods.list({
    customer: customerId,
    type: "card",
    limit: 1,
  });
  return methods.data[0]?.card?.fingerprint ?? null;
}

function paymentIntentIdFromInvoice(invoice: Stripe.Invoice): string | null {
  const embedded = invoice.payments?.data ?? [];
  for (const row of embedded) {
    const piRef = row.payment?.payment_intent;
    const id = typeof piRef === "string" ? piRef : piRef?.id;
    if (id) return id;
  }
  return null;
}

/** Card fingerprint from the invoice's payment intent. */
export async function getPaymentMethodFingerprintFromInvoice(
  stripe: Stripe,
  invoice: Stripe.Invoice,
): Promise<string | null> {
  let piId = paymentIntentIdFromInvoice(invoice);

  if (!piId) {
    const listed = await stripe.invoicePayments.list({
      invoice: invoice.id,
      limit: 5,
    });
    for (const row of listed.data) {
      const piRef = row.payment?.payment_intent;
      piId = typeof piRef === "string" ? piRef : piRef?.id ?? null;
      if (piId) break;
    }
  }

  if (!piId) return null;

  const pi = await stripe.paymentIntents.retrieve(piId, {
    expand: ["payment_method"],
  });
  return cardFingerprintFromPaymentMethod(pi.payment_method);
}

/**
 * Conversion-time fraud checks — hard-block shared payment method between
 * referrer and referred; flag edge cases for manual review (PENDING commission).
 */
export async function evaluateConversionFraud({
  stripe,
  referrerId,
  referredCustomerId,
  invoice,
  signupFlags = [],
}: {
  stripe: Stripe;
  referrerId: string;
  referredCustomerId: string;
  invoice: Stripe.Invoice;
  signupFlags?: string[];
}): Promise<FraudEvaluation> {
  const flags = [...signupFlags];

  const referrer = await prisma.user.findUnique({
    where: { id: referrerId },
    select: { stripeCustomerId: true },
  });

  const [referredFingerprint, referrerFingerprint] = await Promise.all([
    getPaymentMethodFingerprintFromInvoice(stripe, invoice),
    referrer?.stripeCustomerId
      ? getPaymentMethodFingerprintFromCustomer(stripe, referrer.stripeCustomerId)
      : Promise.resolve(null),
  ]);

  if (!referredFingerprint) {
    flags.push("missing_referred_payment_fingerprint");
  }
  if (referrer?.stripeCustomerId && !referrerFingerprint) {
    flags.push("missing_referrer_payment_fingerprint");
  }

  if (
    referredFingerprint &&
    referrerFingerprint &&
    referredFingerprint === referrerFingerprint
  ) {
    return {
      blocked: true,
      reason: "same_payment_method",
      suspicious: false,
      flags: [...flags, "same_payment_method"],
    };
  }

  const suspicious =
    flags.includes("no_linked_click") ||
    flags.includes("missing_signup_ip") ||
    flags.includes("missing_referred_payment_fingerprint") ||
    flags.includes("missing_referrer_payment_fingerprint");

  return { blocked: false, suspicious, flags };
}
