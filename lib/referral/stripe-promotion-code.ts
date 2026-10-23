/**
 * Legacy referral-promotion helper retained for historical compatibility.
 * Cash-only referral code creation and checkout have no caller here; stored
 * coupon/promo IDs are history only and must never be applied.
 */
import type { CreatorReferralCode } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { getReferralProgramSettings } from "@/lib/referral/settings";

type ReferralCodeRow = Pick<
  CreatorReferralCode,
  "id" | "userId" | "code" | "stripePromotionCodeId"
>;

/** Stripe customer-facing promo codes: alphanumeric + hyphens, max 40 chars. */
export function toStripePromotionCodeValue(code: string): string {
  const sanitized = code
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 40);
  return sanitized || `ref-${Math.random().toString(36).slice(2, 10)}`;
}

function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}

async function persistPromotionCodeId(
  codeRowId: string,
  stripePromotionCodeId: string,
): Promise<void> {
  await prisma.creatorReferralCode.update({
    where: { id: codeRowId },
    data: { stripePromotionCodeId },
  });
}

async function createStripePromotionCode(
  codeRow: ReferralCodeRow,
  couponId: string,
  codeValue: string,
): Promise<string> {
  const promo = await stripe.promotionCodes.create({
    promotion: { type: "coupon", coupon: couponId },
    code: codeValue,
    metadata: {
      referralCodeId: codeRow.id,
      userId: codeRow.userId,
      source: "ripple_referral",
    },
  });
  return promo.id;
}

async function findExistingPromotionCodeId(
  codeValue: string,
): Promise<string | null> {
  const listed = await stripe.promotionCodes.list({
    code: codeValue,
    limit: 1,
  });
  return listed.data[0]?.id ?? null;
}

/**
 * Legacy provisioning entry point. No cash-only referral flow calls it.
 * Returns the historical promo id, or null when provisioning is unavailable.
 */
export async function ensureReferrerStripePromotionCode(
  codeRow: ReferralCodeRow,
): Promise<string | null> {
  if (codeRow.stripePromotionCodeId) {
    return codeRow.stripePromotionCodeId;
  }

  if (!isStripeConfigured()) {
    return null;
  }

  const settings = await getReferralProgramSettings();
  const couponId = settings.stripeCouponId?.trim();
  if (!couponId) {
    return null;
  }

  const baseValue = toStripePromotionCodeValue(codeRow.code);

  for (let attempt = 0; attempt < 5; attempt++) {
    const codeValue =
      attempt === 0 ? baseValue : `${baseValue}-${attempt + 1}`;

    try {
      const promoId = await createStripePromotionCode(
        codeRow,
        couponId,
        codeValue,
      );
      await persistPromotionCodeId(codeRow.id, promoId);
      return promoId;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const duplicate =
        typeof err === "object" &&
        err != null &&
        "code" in err &&
        (err as { code?: string }).code === "resource_already_exists";

      if (duplicate || message.toLowerCase().includes("already exists")) {
        const existingId = await findExistingPromotionCodeId(codeValue);
        if (existingId) {
          await persistPromotionCodeId(codeRow.id, existingId);
          return existingId;
        }
        continue;
      }

      console.error(
        "[referral/stripe-promotion-code] create failed:",
        codeRow.id,
        err,
      );
      return null;
    }
  }

  return null;
}
