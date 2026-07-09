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
import type { UltraApplicationStatus } from "@prisma/client";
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

  // Statuses a decision may claim FROM. Approve/reject must claim from BOTH
  // pre-decision statuses: the apply route creates qualified applicants
  // directly at WAITLISTED (app/api/ultra/apply/route.ts — status:
  // lead.qualified ? "WAITLISTED" : "PENDING") and the admin Waitlist button
  // parks apps there — with a PENDING-only claim those rows would 409 forever
  // (this PATCH is the only plan:"ULTRA" write path). The waitlist action
  // keeps claiming from PENDING only, so waitlisting a WAITLISTED (or
  // decided) app stays an idempotent 409 no-op.
  const claimableStatuses: UltraApplicationStatus[] =
    parsed.data.action === "waitlist"
      ? ["PENDING"]
      : ["PENDING", "WAITLISTED"];

  // Atomic FIRST-DECISION claim (idempotency guard). The transition is a
  // compare-and-set on the pre-decision statuses via updateMany: exactly
  // one caller flips pre-decision → decided (count 1); a double-click /
  // concurrent approve finds count 0 and is a no-op. This is what stops the
  // Stripe cancel from running twice and the decision email from being
  // re-sent. The winning claim also returns the user's POST-CLAIM billing
  // pointers (read inside the same tx off the plan flip) so the cancel below
  // acts on fresh state, not the pre-transaction snapshot.
  const claim = await prisma.$transaction(async (tx) => {
    const { count } = await tx.ultraApplication.updateMany({
      where: { id, status: { in: claimableStatuses } },
      data: {
        status,
        notes: parsed.data.notes ?? application.notes,
        reviewedAt,
        reviewedByAdminId: adminId!,
      },
    });
    if (count === 0) return { claimed: false as const };

    if (parsed.data.action === "approve") {
      const updated = await tx.user.update({
        where: { id: application.userId },
        data: { plan: "ULTRA", trialDecisionMade: true },
        select: { stripeCustomerId: true, stripeSubscriptionId: true },
      });
      return { claimed: true as const, billing: updated };
    }
    return { claimed: true as const, billing: null };
  });

  if (!claim.claimed) {
    // A prior (or concurrent winning) call already decided this application.
    // Idempotent no-op — never re-run the Stripe cancel, re-send the decision
    // email, or re-fire the alerts.
    return NextResponse.json(
      { error: "Application already decided" },
      { status: 409 },
    );
  }

  // Legacy-sub cancel runs AFTER the transaction commits and OUTSIDE any
  // transaction (hard rail): the plan is already ULTRA at this point and a
  // Stripe failure must never block the approval.
  if (parsed.data.action === "approve") {
    // Post-claim billing pointers (read inside the winning tx). Only the claim
    // winner reaches here, so the cancel runs exactly once on fresh data.
    const stripeCustomerId = claim.billing?.stripeCustomerId ?? null;
    const stripeSubscriptionId = claim.billing?.stripeSubscriptionId ?? null;

    const cancelResult = await cancelLegacyStripeSubscription({
      userId: application.userId,
      stripeCustomerId,
      stripeSubscriptionId,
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
      //
      // entityType/entityId scope the alert's dedup fingerprint to THIS creator
      // (see lib/alerts/record.ts computeFingerprint): without them, every
      // user's cancel failure shares the source:code fingerprint and later
      // failures overwrite earlier ones — masking that N different creators are
      // stuck double-billing.
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_ADMIN_ULTRA_APPROVE,
        code: ALERT_CODES.ULTRA_LEGACY_SUB_CANCEL_FAILED,
        message: `Ultra approve for user ${application.userId}: legacy Stripe subscription cancel failed — cancel it manually in the Stripe dashboard to stop double-billing`,
        entityType: "user",
        entityId: application.userId,
        context: {
          userId: application.userId,
          subscriptionId: stripeSubscriptionId,
          customerId: stripeCustomerId,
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
