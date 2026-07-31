/**
 * PATCH /api/admin/ultra/applications/[id] — approve / reject / waitlist.
 *
 * ═══ WHAT APPROVE DOES, AND WHAT IT STOPPED DOING (spec Q17) ═══════════════
 * Approve attaches the creator to the Ripple PLATFORM org, which is what makes
 * them assignable to platform VAs and editors. It does NOT touch their plan and
 * it does NOT touch their billing.
 *
 * It used to do both, and both are gone for the same reason. The flow was built
 * when approval MOVED the creator onto the ULTRA tier: it wrote
 * `plan: "ULTRA"`, then CANCELLED their legacy PRO/MAX Stripe subscription
 * because ULTRA replaced what they were paying for. Spec Q17 deleted that tier
 * and re-implemented its entitlements in PRO and MAX — so the creator's PRO/MAX
 * subscription is now precisely what pays for the managed service, and
 * cancelling it on approval would cancel a paying customer's subscription and
 * strip the entitlements the approval was meant to grant.
 *
 * ⛔ Do not "restore" the cancel. There is no longer a tier for it to hand the
 * customer over to.
 *
 * Admission to the fulfilment ROSTER remains a separate, explicit admin action
 * (POST /api/admin/ultra/va-assignments) — membership is what gates the managed
 * chain now; see lib/va/managed-creator.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma, type UltraApplicationStatus } from "@prisma/client";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { acquireCreatorLifecycleLock } from "@/lib/creator-lifecycle-lock";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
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
          // Current org — the approve attaches the creator to the platform org
          // only when this is null (never overwrite a different org).
          brandId: true,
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
  // decided) app stays an idempotent 409 no-op. (This PATCH used to be the
  // ONLY plan-write path for the managed tier; spec Q17 deleted the tier and
  // with it that write — approve now only attaches the platform org.)
  const claimableStatuses: UltraApplicationStatus[] =
    parsed.data.action === "waitlist"
      ? ["PENDING"]
      : ["PENDING", "WAITLISTED"];

  // Atomic FIRST-DECISION claim (idempotency guard). The transition is a
  // compare-and-set on the pre-decision statuses via updateMany: exactly
  // one caller flips pre-decision → decided (count 1); a double-click /
  // concurrent approve finds count 0 and is a no-op. This is what stops the
  // decision email from being re-sent.
  let claim: { claimed: false } | { claimed: true };
  try {
    claim = await prisma.$transaction(
      async (tx) => {
        // (J11) Lifecycle lock FIRST on the APPROVE branch — BEFORE the
        // application-row compare-and-set below — restoring the {advisory(creator)
        // → row locks} order every other lifecycle writer takes (lib/user-delete.ts,
        // lib/remove-creator.ts, the ultra brand-reassign). J10 scoped the lock to
        // approve correctly but placed it AFTER the CAS: the CAS grabbed the
        // application ROW lock, then approve blocked waiting for the advisory lock a
        // concurrent account-delete held — while that delete's user.delete CASCADE
        // (UltraApplication.userId ON DELETE Cascade) blocked waiting for THIS tx's
        // application row lock → a textbook ABBA Postgres deadlock (aborted P2034,
        // which the P2028-only catch below rethrew as a 500). Taking the advisory
        // lock first collapses the cycle: the approve and the delete serialize on
        // the advisory key, and whichever loses waits holding NO row locks.
        //
        // reject and waitlist write NO membership / brandId (the CAS alone
        // serializes competing decisions), so they take NO lock and must not block
        // on it. A losing / concurrent approve now MAY wait on the advisory lock
        // before its CAS returns count 0 — that ordering wait is REQUIRED, not
        // wasted; do not "optimise" the lock back behind the CAS. Keyed on the
        // creator (application.userId, from the pre-tx read), not the application;
        // the CAS still guards against a stale decision.
        if (parsed.data.action === "approve") {
          await acquireCreatorLifecycleLock(tx, application.userId);
        }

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
          // The `plan: "ULTRA"` write that used to open this block is GONE — see
          // the module header. The approvee keeps whatever tier they are paying
          // for; approval grants ORG ATTACHMENT, not a plan.
          //
          // Attach the freshly-approved creator to the Ripple PLATFORM org,
          // ATOMICALLY with the approval (same claim tx). Managed creators are
          // Ripple's own clients, so they belong to the platform org — this is
          // what makes them assignable to platform VAs/editors with no extra admin
          // step. Guarded by the advisory lock taken above (BEFORE the CAS), so it
          // can't interleave with a concurrent reassign/delete of the same creator
          // and leave a stale cross-org membership (the J8-1 class). The
          // membership upsert is idempotent. getOrCreatePlatformOrg lazily creates
          // the org if needed.
          const platformOrg = await getOrCreatePlatformOrg(tx);
          await tx.brandMembership.upsert({
            where: {
              brandId_creatorId: {
                brandId: platformOrg.id,
                creatorId: application.userId,
              },
            },
            create: { brandId: platformOrg.id, creatorId: application.userId },
            update: {},
          });

          // (J10-1d) Stamp User.brandId ONLY when it is STILL null IN-TX, as an
          // atomic compare-and-set (updateMany WHERE brandId:null) — NOT gated on
          // the pre-tx `application.user.brandId` snapshot read outside the lock.
          // A brandId set by a concurrent reassign / VA-assign after that snapshot
          // is therefore NEVER overwritten (the CAS matches 0 rows); an existing
          // (possibly different) org is preserved.
          await tx.user.updateMany({
            where: { id: application.userId, brandId: null },
            data: { brandId: platformOrg.id },
          });

          return { claimed: true as const };
        }
        return { claimed: true as const };
      },
      // (J10-1) Explicit tx budget: the approve branch's lifecycle lock can BLOCK
      // behind a concurrent account-delete of the same creator holding the SAME
      // key up to 60s (lib/user-delete.ts). On Prisma's default 5s interactive
      // timeout that wait dies P2028 → an uncaught 500. Match the delete's window
      // so approve can wait the lock out; a genuine overrun maps to a retryable
      // 409 (see the catch), never a 500.
      //
      // (J11-F2) ACCEPTED POLICY — waiter budget == holder budget (both 60s). A
      // near-maximal wait on the advisory lock is INTENTIONALLY allowed to exhaust
      // the budget and return a retryable 409 (P2028 → below) rather than enlarging
      // the budget to leave teardown headroom: a 60s request already brushes the
      // platform's request limits, so we do NOT grow it. The admin simply
      // re-issues; the CAS makes the retry idempotent.
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (err) {
    // (J10-1) The tx exceeded its budget — in practice blocking on the lifecycle
    // advisory lock behind a long-running account-delete of the same creator.
    // Prisma surfaces the interactive-transaction timeout as P2028. Map it to a
    // retryable 409 so the admin can re-issue the decision, never a 500.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2028"
    ) {
      return NextResponse.json(
        { error: "That decision timed out, please try again" },
        { status: 409 },
      );
    }
    // (J11-F1) A Postgres deadlock / serialization abort (P2034, or the raw
    // 40P01/40001 SQLSTATEs). Taking the advisory lock before the CAS removes the
    // known approve↔account-delete ABBA cycle, but Postgres can still elect this
    // tx as a deadlock victim against a different concurrent writer and abort it.
    // An aborted tx commits NOTHING, so the post-commit Stripe cancel / decision
    // email / alerts (all gated on claim.claimed below) never run. Surface the
    // abort as a retryable 409 — NEVER a 500 — using the repo-wide classifier that
    // lib/community/opportunities/lock-order.ts uses (P2034 + raw SQLSTATEs).
    if (isRetryableTxConflict(err)) {
      return NextResponse.json(
        { error: "That decision hit a write conflict, please try again" },
        { status: 409 },
      );
    }
    throw err;
  }

  if (!claim.claimed) {
    // A prior (or concurrent winning) call already decided this application.
    // Idempotent no-op — never re-run the Stripe cancel, re-send the decision
    // email, or re-fire the alerts.
    return NextResponse.json(
      { error: "Application already decided" },
      { status: 409 },
    );
  }

  // ═══ THE LEGACY-SUB CANCEL USED TO RUN HERE — DELETED (spec Q17) ═════════
  // It cancelled the approvee's PRO/MAX Stripe subscription after the claim
  // committed, because approval moved them onto ULTRA and holding both would
  // have double-billed them. With ULTRA deleted and its entitlements
  // implemented in PRO and MAX, that subscription is exactly what the creator
  // now pays for the managed service WITH — cancelling it would strip the
  // entitlement the approval grants and end a paying customer's subscription.
  //
  // Gone with it: the post-cancel billing-pointer cleanup, the FOUND-NOTHING
  // WARN, the cancel-failure CRITICAL alert, and the admin in-app notice. All
  // four existed only to make the cancel safe. `ULTRA_LEGACY_SUB_CANCEL_FAILED`
  // is retained in the alert registry as a tombstone so historical Alert rows
  // still resolve; nothing raises it any more.


  // Decision email is a POST-decision best-effort side effect: the decision has
  // already committed (the updateMany claim above), so an email/outbox failure
  // must NEVER turn a committed approval into a 500. A 500 here would tell the
  // admin the action failed, yet a re-PATCH matches 0 pre-decision rows →
  // 409 "already decided" with NO email re-sent and NO outbox row for the
  // drainer to retry, silently dropping the notice AND (on approve) leaving the
  // legacy-sub cancel already done. Mirror the never-fatal cancel-failure
  // branch: alert best-effort (recordAlert never throws) and still return 200.
  try {
    await sendUltraApplicationEmail({
      userId: application.userId,
      to: application.user.email,
      creatorName: application.user.name,
      decision: status,
      reviewedAt,
    });
  } catch (emailError) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_ADMIN_ULTRA_APPROVE,
      code: ALERT_CODES.EMAIL_DELIVERY_FAILED,
      message: `Ultra ${status} decision email for user ${application.userId} failed to enqueue — the decision stands; notify the creator manually`,
      entityType: "user",
      entityId: application.userId,
      context: {
        userId: application.userId,
        decision: status,
        error:
          emailError instanceof Error
            ? emailError.message
            : String(emailError),
      },
    });
  }

  return NextResponse.json({ ok: true, status });
}
