/**
 * Referral attribution pipeline — click, signup, and conversion tracking.
 */
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import {
  getReferralProgramSettings,
  isReferralProgramActive,
} from "@/lib/referral/settings";
import { normalizeReferralCode, resolveReferralCode } from "@/lib/referral/codes";
import {
  evaluateConversionFraud,
  evaluateSignupFraud,
  findLinkedClickForCode,
  getPaymentMethodFingerprintFromInvoice,
} from "@/lib/referral/fraud";
import { maskEmail } from "@/lib/referral/mask";
import {
  sendReferralSuspiciousAlertEmail,
  sendReferrerConversionEmail,
} from "@/lib/referral/emails";
import { resolveReferrerRewardCents } from "@/lib/referral/reward-amount";
import { stripe } from "@/lib/stripe";

export async function trackReferralClick(
  code: string,
  ipHash?: string,
): Promise<{ tracked: boolean; attributionId?: string }> {
  if (!(await isReferralProgramActive())) {
    return { tracked: false };
  }

  const resolved = await resolveReferralCode(code);
  if (!resolved) {
    return { tracked: false };
  }

  const attribution = await prisma.referralAttribution.create({
    data: {
      referrerId: resolved.userId,
      referralCodeId: resolved.id,
      status: "CLICKED",
      ipHash: ipHash ?? null,
    },
  });

  return { tracked: true, attributionId: attribution.id };
}

export async function attributeSignup(
  referredUserId: string,
  refCode: string,
  ipHash?: string,
): Promise<{ attributed: boolean; status?: string }> {
  if (!(await isReferralProgramActive())) {
    return { attributed: false };
  }

  const normalized = normalizeReferralCode(refCode);
  if (!normalized) {
    return { attributed: false };
  }

  const resolved = await resolveReferralCode(normalized);
  if (!resolved) {
    return { attributed: false };
  }

  const existing = await prisma.referralAttribution.findUnique({
    where: { referredUserId },
  });
  if (existing) {
    return { attributed: true, status: existing.status };
  }

  const [referredUser, referrerUser, linkedClick] = await Promise.all([
    prisma.user.findUnique({
      where: { id: referredUserId },
      select: { email: true },
    }),
    prisma.user.findUnique({
      where: { id: resolved.userId },
      select: { email: true },
    }),
    findLinkedClickForCode(resolved.id),
  ]);

  if (!referredUser) {
    return { attributed: false };
  }

  const isSelfReferral =
    resolved.userId === referredUserId ||
    (referrerUser != null &&
      referredUser.email.trim().toLowerCase() ===
        referrerUser.email.trim().toLowerCase());

  const signupIpHash = ipHash ?? null;
  const clickIpHash = linkedClick?.ipHash ?? null;

  let fraudFlags: string[] = [];
  let invalidReason: string | null = null;
  let status: "INVALID" | "SIGNED_UP" = isSelfReferral ? "INVALID" : "SIGNED_UP";

  if (isSelfReferral) {
    invalidReason = "self_referral";
    fraudFlags = ["self_referral"];
  } else {
    const fraud = await evaluateSignupFraud({
      referrerId: resolved.userId,
      referralCodeId: resolved.id,
      signupIpHash: signupIpHash ?? undefined,
    });
    fraudFlags = fraud.flags;
    if (fraud.blocked) {
      status = "INVALID";
      invalidReason = fraud.reason ?? "fraud";
    }
  }

  const attribution = await prisma.referralAttribution.create({
    data: {
      referrerId: resolved.userId,
      referralCodeId: resolved.id,
      referredUserId,
      status,
      signedUpAt: status === "SIGNED_UP" ? new Date() : null,
      ipHash: signupIpHash,
      clickIpHash,
      signupIpHash,
      isSelfReferral,
      invalidReason,
      fraudFlags,
    },
  });

  return { attributed: true, status: attribution.status };
}

export async function recordConversion(
  referredUserId: string,
  stripeEventId: string,
  subscriptionId?: string,
  customerId?: string,
  invoice?: Stripe.Invoice,
  priceId?: string | null,
): Promise<{ converted: boolean; commissionId?: string }> {
  if (!(await isReferralProgramActive())) {
    return { converted: false };
  }

  const existingCommission = await prisma.referralCommission.findUnique({
    where: { idempotencyKey: stripeEventId },
  });
  if (existingCommission) {
    return { converted: true, commissionId: existingCommission.id };
  }

  const settings = await getReferralProgramSettings();

  try {
    const txResult = await prisma.$transaction(async (tx) => {
      const attribution = await tx.referralAttribution.findUnique({
        where: { referredUserId },
        select: {
          id: true,
          referrerId: true,
          status: true,
          isSelfReferral: true,
          fraudFlags: true,
        },
      });

      if (
        !attribution ||
        attribution.status !== "SIGNED_UP" ||
        attribution.isSelfReferral
      ) {
        return { converted: false };
      }

      const referredCustomerId = customerId;
      if (!referredCustomerId || !invoice) {
        return { converted: false };
      }

      const fraud = await evaluateConversionFraud({
        stripe,
        referrerId: attribution.referrerId,
        referredCustomerId,
        invoice,
        signupFlags: attribution.fraudFlags,
      });

      const referredFingerprint =
        await getPaymentMethodFingerprintFromInvoice(stripe, invoice);

      if (fraud.blocked) {
        await tx.referralAttribution.update({
          where: { id: attribution.id },
          data: {
            status: "INVALID",
            invalidReason: fraud.reason ?? "fraud",
            fraudFlags: fraud.flags,
            referredPaymentMethodFingerprint: referredFingerprint,
          },
        });
        return { converted: false };
      }

      const converted = await tx.referralAttribution.updateMany({
        where: {
          id: attribution.id,
          status: "SIGNED_UP",
          isSelfReferral: false,
        },
        data: {
          status: "CONVERTED",
          convertedAt: new Date(),
          stripeSubscriptionId: subscriptionId ?? null,
          stripeCustomerId: referredCustomerId,
          fraudFlags: fraud.flags,
          referredPaymentMethodFingerprint: referredFingerprint,
        },
      });

      if (converted.count !== 1) {
        const existingForAttribution = await tx.referralCommission.findFirst({
          where: { attributionId: attribution.id },
          select: { id: true },
        });
        return existingForAttribution
          ? { converted: true, commissionId: existingForAttribution.id }
          : { converted: false };
      }

      const commissionStatus = fraud.suspicious ? "PENDING" : "APPROVED";
      const amountCents = resolveReferrerRewardCents(settings, priceId);

      const commission = await tx.referralCommission.create({
        data: {
          attributionId: attribution.id,
          referrerId: attribution.referrerId,
          amountCents,
          status: commissionStatus,
          idempotencyKey: stripeEventId,
        },
      });

      return {
        converted: true,
        commissionId: commission.id,
        emailContext: {
          referrerId: attribution.referrerId,
          attributionId: attribution.id,
          amountCents,
          suspicious: fraud.suspicious,
          flags: fraud.flags,
        },
      };
    });

    if (txResult.emailContext) {
      const referredUser = await prisma.user.findUnique({
        where: { id: referredUserId },
        select: { email: true },
      });
      const maskedEmail = referredUser?.email
        ? maskEmail(referredUser.email)
        : "***";
      const ctx = txResult.emailContext;

      if (ctx.suspicious) {
        void sendReferralSuspiciousAlertEmail(
          ctx.attributionId,
          ctx.flags,
          `Referral conversion for ${maskedEmail} flagged for manual review (commission PENDING).`,
        ).catch((err) =>
          console.error("[referral/attribution] suspicious alert failed:", err),
        );
      } else {
        void sendReferrerConversionEmail(
          ctx.referrerId,
          ctx.amountCents,
          maskedEmail,
        ).catch((err) =>
          console.error("[referral/attribution] conversion email failed:", err),
        );
      }
    }

    return {
      converted: txResult.converted,
      commissionId: txResult.commissionId,
    };
  } catch {
    const raced = await prisma.referralCommission.findUnique({
      where: { idempotencyKey: stripeEventId },
    });
    if (raced) {
      return { converted: true, commissionId: raced.id };
    }

    const attribution = await prisma.referralAttribution.findUnique({
      where: { referredUserId },
      select: { id: true },
    });
    if (attribution) {
      const existingForAttribution = await prisma.referralCommission.findFirst({
        where: { attributionId: attribution.id },
        select: { id: true },
      });
      if (existingForAttribution) {
        return {
          converted: true,
          commissionId: existingForAttribution.id,
        };
      }
    }

    throw new Error("Failed to record referral conversion");
  }
}
