/**
 * PATCH /api/admin/ultra/applications/[id] — approve / reject / waitlist.
 *
 * Approve also CANCELS the creator's legacy PRO/MAX Stripe subscription
 * (Inc 9 — an Ultra creator must not keep double-paying a self-serve tier).
 * The Stripe call runs AFTER the DB transaction commits and OUTSIDE any
 * transaction: a Stripe outage must never block or roll back the approval.
 * On cancel failure we alert admins and still approve — billing cleanup is
 * manual then.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { notifyAdminsInApp } from "@/lib/notify-admins";
import { cancelLegacyStripeSubscription } from "@/lib/ultra/cancel-legacy-subscription";
import { sendUltraApplicationEmail, type UltraApplicationDecision } from "@/lib/email/ultra-application";

const patchSchema = z.object({
  action: z.enum(["approve", "reject", "waitlist"]),
  notes: z.string().max(5000).optional(),
});

const ACTION_TO_STATUS: Record<
  z.infer<typeof patchSchema>["action"],
  UltraApplicationDecision
> = {
  approve: "APPROVED",
  reject: "REJECTED",
  waitlist: "WAITLISTED",
};

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId: adminId, error } = await requireAdmin();
  if (error) return error;

  const { id } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const application = await prisma.ultraApplication.findUnique({
    where: { id },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          plan: true,
          stripeCustomerId: true,
          stripeSubscriptionId: true,
        },
      },
    },
  });
  if (!application) {
    return NextResponse.json({ error: "Application not found" }, { status: 404 });
  }

  if (application.user.role === "BRAND") {
    return NextResponse.json(
      { error: "Ultra applications are creator-only — reject brand org accounts" },
      { status: 400 },
    );
  }

  const status = ACTION_TO_STATUS[parsed.data.action];
  const reviewedAt = new Date();

  await prisma.$transaction(async (tx) => {
    await tx.ultraApplication.update({
      where: { id },
      data: {
        status,
        notes: parsed.data.notes ?? application.notes,
        reviewedAt,
        reviewedByAdminId: adminId!,
      },
    });

    if (parsed.data.action === "approve") {
      await tx.user.update({
        where: { id: application.userId },
        data: { plan: "ULTRA", trialDecisionMade: true },
      });
    }
  });

  // Legacy-sub cancel runs AFTER the transaction commits and OUTSIDE any
  // transaction (hard rail): the plan is already ULTRA at this point and a
  // Stripe failure must never block the approval.
  if (parsed.data.action === "approve") {
    const cancelResult = await cancelLegacyStripeSubscription({
      userId: application.userId,
      stripeCustomerId: application.user.stripeCustomerId,
      stripeSubscriptionId: application.user.stripeSubscriptionId,
    });

    if (cancelResult.ok) {
      // Guarded cleanup: clear the legacy billing pointers ONLY where the
      // stored sub id is one we actually canceled — a concurrent webhook that
      // already moved the row wins (updateMany matches 0 rows). The plan is
      // deliberately untouched; the webhook's `customer.subscription.deleted`
      // replay for this cancel is a no-op (deactivatePro pins plan PRO/MAX).
      for (const canceledId of cancelResult.canceled) {
        await prisma.user.updateMany({
          where: { id: application.userId, stripeSubscriptionId: canceledId },
          data: {
            stripeSubscriptionId: null,
            stripePriceId: null,
            planExpiresAt: null,
          },
        });
      }
    } else {
      // Approval stands (plan already ULTRA) — billing cleanup is manual.
      // recordAlert + notifyAdminsInApp both never throw by contract.
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_ADMIN_ULTRA_APPROVE,
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        message: `Ultra approve for user ${application.userId}: legacy Stripe subscription cancel failed — cancel it manually in the Stripe dashboard to stop double-billing`,
        context: {
          userId: application.userId,
          subscriptionId: application.user.stripeSubscriptionId,
          customerId: application.user.stripeCustomerId,
          error: cancelResult.error,
        },
      });
      await notifyAdminsInApp({
        type: "ULTRA_LEGACY_SUB_CANCEL_FAILED",
        title: "Ultra approve: legacy subscription cancel failed",
        body: `${application.user.email} was approved for Ultra, but their legacy Stripe subscription could not be canceled — cancel it manually to avoid double-billing.`,
        dedupeKey: `ultra-legacy-cancel-${application.userId}`,
      });
    }
  }

  await sendUltraApplicationEmail({
    userId: application.userId,
    to: application.user.email,
    creatorName: application.user.name,
    decision: status,
    reviewedAt,
  });

  return NextResponse.json({ ok: true, status });
}
