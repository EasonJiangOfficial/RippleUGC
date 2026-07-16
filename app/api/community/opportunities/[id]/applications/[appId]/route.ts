/**
 * Leader application decision — PATCH accept / decline (plan §3.2/§8, verifier C2).
 *
 * Guard: `requireCommunityLeader()` → 404 flag-off. The application is bound to
 * {appId, opportunityId=[id], communityId=leader.communityId} INSIDE the lock —
 * you can NEVER accept opp-X's application via opp-Y's route (same-tenant
 * resource confusion), and a cross-tenant miss → 404.
 *
 * ACCEPT counts accepted applications INSIDE the opportunity FOR UPDATE tx (C2 —
 * a slot-oversell race otherwise): accepting the (slots+1)th → 409 slots_full;
 * the accept that fills the last slot ALSO auto-closes the parent
 * (status=CLOSED, closeReason=FULL). `decisionVersion++` on every real
 * transition feeds the notification dedupe key (a 2nd ACCEPT after a reversal is
 * NOT suppressed). Applicant is notified post-commit. A DECLINED→ACCEPTED against
 * a CLOSED/expired/full parent → 409. Per-app reversal abuse → 429.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  withJsonErrorBoundary,
  parseJsonBody,
} from "@/lib/api/json-boundary";
import {
  acquireOpportunityWriteLocks,
  countAcceptedApplications,
  withOpportunityTxRetry,
} from "@/lib/community/opportunities/lock-order";
import { applicationDecisionSchema } from "@/lib/community/opportunities/schemas";
import {
  conflict,
  isOpportunityHttpError,
  notFound,
} from "@/lib/community/opportunities/errors";
import {
  decisionThrottleChecks,
  reversalCheck,
  enforceRateLimits,
} from "@/lib/community/opportunities/rate-limits";
import { notifyApplicationDecision } from "@/lib/community/opportunities/notifications";

type Ctx = { params: Promise<{ id: string; appId: string }> };

interface DecisionOutcome {
  transitioned: boolean;
  applicantId: string | null;
  decisionVersion: number;
  opportunityTitle: string;
  status: "ACCEPTED" | "DECLINED";
  opportunityStatus: string;
}

async function handlePatch(req: Request, ctx: Ctx): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  if (!leader.opportunitiesEnabled) {
    return NextResponse.json({ error: "opportunities_disabled" }, { status: 404 });
  }
  const { id, appId } = await ctx.params;

  // Early THROTTLES (per-user + per-community) — safe before the app is scoped to
  // this tenant; both keys are namespaced to the actor / their own community, so
  // a foreign appId can never burn another tenant's throttle (CX-4).
  const throttle = await enforceRateLimits(
    decisionThrottleChecks(leader.userId, leader.communityId),
  );
  if (!throttle.allowed) {
    return NextResponse.json(
      { error: throttle.code },
      { status: 429, headers: { "Retry-After": String(throttle.retryAfterSec) } },
    );
  }

  const body = await parseJsonBody(req);
  const parsed = applicationDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  const target = parsed.data.status;
  const now = new Date();

  // CX-4: confirm the application belongs to THIS leader's community BEFORE
  // spending a per-app reversal token. A foreign/cross-tenant appId 404s here
  // (no reversal bucket consumed), and the reversal key is itself
  // community-namespaced. The AUTHORITATIVE bind still runs under the opportunity
  // lock inside the tx below — this pre-tx read only gates the token spend.
  const owned = await prisma.communityOpportunityApplication.findFirst({
    where: { id: appId, opportunityId: id, communityId: leader.communityId },
    // applicantId is pre-read ONLY to identify WHICH BrandMembership to lock FOR
    // UPDATE inside the tx (CJV-1 / codex #1). applicantId is monotone (a live id
    // can only ever be SET-NULL on account deletion, never re-pointed), so this
    // pre-tx value is safe to key the lock on: the authoritative bind + decision
    // still run under the locks below.
    select: { id: true, applicantId: true },
  });
  if (!owned) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const preApplicantId = owned.applicantId;

  const reversal = await enforceRateLimits([
    reversalCheck(leader.communityId, appId),
  ]);
  if (!reversal.allowed) {
    return NextResponse.json(
      { error: reversal.code },
      { status: 429, headers: { "Retry-After": String(reversal.retryAfterSec) } },
    );
  }

  try {
    const outcome = await withOpportunityTxRetry<DecisionOutcome>(() =>
      prisma.$transaction(async (tx) => {
        // CJV-1 / codex #1: acquire locks in THE ONE ORDER — community User FOR
        // SHARE → applicant BrandMembership FOR UPDATE → opportunity FOR UPDATE.
        // For an ACCEPT we lock the applicant's membership FOR UPDATE so a
        // concurrent roster removal / account deletion (which takes the
        // membership write BEFORE the opportunity) SERIALIZES against us: the
        // FOR UPDATE blocks on removal's uncommitted delete, and when it commits
        // the membership is GONE → 409 applicant_not_member. This closes the race
        // for EVERY app status (DECLINED→ACCEPTED included), which the prior
        // opportunity-only lock missed because removal never locks a DECLINED
        // app's opportunity. A DECLINE needs NO membership lock (it must stay
        // available for tombstoned/removed rows), so it locks community →
        // opportunity only. Never lock membership↔opportunity out of order.
        const lockMemberId =
          target === "ACCEPTED" && preApplicantId !== null
            ? preApplicantId
            : undefined;
        const locks = await acquireOpportunityWriteLocks(tx, {
          communityId: leader.communityId,
          memberId: lockMemberId,
          opportunityId: id,
        });
        const c = locks.community;
        if (!c || c.role !== "BRAND" || c.orgType !== "COMMUNITY" || !c.opportunitiesEnabled) {
          throw notFound("opportunities_disabled");
        }
        // The applicant's membership was locked FOR UPDATE (ACCEPT only). A null
        // result means a concurrent removal/deletion committed → they are no
        // longer a member → the accept can never (re)consume a slot. Checked
        // BEFORE the opportunity because acquireOpportunityWriteLocks short-
        // circuits (opportunity=undefined) on a null membership.
        if (lockMemberId !== undefined && locks.membership == null) {
          throw conflict("applicant_not_member");
        }
        const opp = locks.opportunity;
        if (!opp) throw notFound("not_found");

        const parent = await tx.communityOpportunity.findUnique({
          where: { id },
          select: { title: true },
        });

        // Bind the application to {appId, opportunityId, communityId} — a
        // mismatched parent/tenant misses → 404.
        const app = await tx.communityOpportunityApplication.findFirst({
          where: { id: appId, opportunityId: id, communityId: leader.communityId },
          select: { id: true, status: true, applicantId: true },
        });
        if (!app) throw notFound("not_found");

        const base = {
          transitioned: false as boolean,
          applicantId: app.applicantId,
          decisionVersion: 0,
          opportunityTitle: parent?.title ?? "",
          status: target,
          opportunityStatus: opp.status,
        };

        // Same-state DECLINED→DECLINED → idempotent 200 no-op (no bump, no notify,
        // §8). ACCEPTED→ACCEPTED is NOT short-circuited here — it must still pass
        // the membership guard below (J2-2 #3), so a no-op re-accept of a
        // now-removed / tombstoned member cannot silently keep its slot.
        if (app.status === "DECLINED" && target === "DECLINED") return base;

        if (target === "ACCEPTED") {
          // CJ-1 / J2-2 #3: an ACCEPT must NEVER (re)accept a tombstoned applicant
          // or a member removed during a concurrent removal — and this guard runs
          // for a same-state ACCEPTED→ACCEPTED too, so a no-op re-accept of a
          // removed member 409s instead of silently retaining the slot.
          //  - a SET-NULL tombstone (applicantId === null) can never consume a slot;
          //  - a removed applicant's membership lock came back null above → 409.
          // The membership was already locked FOR UPDATE (lockMemberId) and its
          // absence 409'd before the opportunity read; here we only guard the
          // tombstone (lockMemberId undefined → no membership was locked).
          if (app.applicantId === null) {
            throw conflict("applicant_not_member");
          }

          // Membership-verified same-state ACCEPTED→ACCEPTED → 200 no-op (no
          // decisionVersion bump, no notify). Reached ONLY for a still-live member.
          if (app.status === "ACCEPTED") return base;

          // PENDING→ACCEPTED and DECLINED→ACCEPTED both require a live parent.
          if (opp.status !== "OPEN") throw conflict("invalid_transition");
          if (opp.deadline !== null && opp.deadline.getTime() < now.getTime()) {
            throw conflict("invalid_transition");
          }
          // C2: count accepted INSIDE the opportunity FOR UPDATE tx.
          const acceptedCount = await countAcceptedApplications(tx, id);
          if (opp.slots !== null && acceptedCount >= opp.slots) {
            throw conflict("slots_full");
          }

          const updated = await tx.communityOpportunityApplication.update({
            where: { id: appId },
            data: {
              status: "ACCEPTED",
              decidedAt: now,
              decidedByUserId: leader.userId,
              decisionVersion: { increment: 1 },
            },
            select: { decisionVersion: true, applicantId: true },
          });

          // Auto-close when this accept fills the last slot (Q1).
          let opportunityStatus = opp.status;
          if (opp.slots !== null && acceptedCount + 1 >= opp.slots) {
            await tx.communityOpportunity.update({
              where: { id },
              data: { status: "CLOSED", closeReason: "FULL", closedAt: now },
            });
            opportunityStatus = "CLOSED";
          }

          return {
            transitioned: true,
            applicantId: updated.applicantId,
            decisionVersion: updated.decisionVersion,
            opportunityTitle: parent?.title ?? "",
            status: target,
            opportunityStatus,
          };
        }

        // target === "DECLINED": PENDING→DECLINED or ACCEPTED→DECLINED (revoke).
        // Allowed regardless of parent status; frees a slot but never
        // auto-reopens a full-closed parent (leader reopens manually).
        const updated = await tx.communityOpportunityApplication.update({
          where: { id: appId },
          data: {
            status: "DECLINED",
            decidedAt: now,
            decidedByUserId: leader.userId,
            decisionVersion: { increment: 1 },
          },
          select: { decisionVersion: true, applicantId: true },
        });

        return {
          transitioned: true,
          applicantId: updated.applicantId,
          decisionVersion: updated.decisionVersion,
          opportunityTitle: parent?.title ?? "",
          status: target,
          opportunityStatus: opp.status,
        };
      }),
    );

    if (outcome.transitioned) {
      await notifyApplicationDecision({
        applicantId: outcome.applicantId,
        communityId: leader.communityId,
        opportunityTitle: outcome.opportunityTitle,
        status: outcome.status,
        appId,
        decisionVersion: outcome.decisionVersion,
      });
    }

    return NextResponse.json({
      ok: true,
      application: { id: appId, status: outcome.status },
      opportunityStatus: outcome.opportunityStatus,
    });
  } catch (err) {
    if (isOpportunityHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

export const PATCH = withJsonErrorBoundary(
  "community/opportunities/[id]/applications/[appId] PATCH",
  handlePatch,
);
