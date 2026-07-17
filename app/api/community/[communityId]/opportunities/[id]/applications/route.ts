/**
 * Member application submit — POST.
 *
 * PATH-bound communityId (guard first). Applies to BOTH leader opportunities and
 * approved member referrals (Q4, one flow). Full lock-order step 1→2→3→4
 * (community FOR SHARE → membership FOR UPDATE → opportunity FOR UPDATE →
 * insert) with a bounded retry. The eligibility re-check (`OPEN`, unexpired, room
 * against acceptedCount) is evaluated UNDER the opportunity lock, so it never
 * races an accept that fills the last slot. Starts PENDING (no slot consumed
 * until accepted). Double-submit → P2002 → 409 `already_applied`.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityMemberForOpportunities } from "@/lib/community/opportunities/guard";
import {
  withJsonErrorBoundary,
  parseJsonBody,
} from "@/lib/api/json-boundary";
import {
  acquireOpportunityWriteLocks,
  countAcceptedApplications,
  withOpportunityTxRetry,
} from "@/lib/community/opportunities/lock-order";
import { applyOpportunitySchema } from "@/lib/community/opportunities/schemas";
import { blankToNull } from "@/lib/community/opportunities/write-data";
import {
  conflict,
  forbidden,
  isOpportunityHttpError,
  notFound,
} from "@/lib/community/opportunities/errors";
import {
  applyChecks,
  enforceRateLimits,
} from "@/lib/community/opportunities/rate-limits";

type Ctx = { params: Promise<{ communityId: string; id: string }> };

function isP2002(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "P2002"
  );
}

async function handlePost(req: Request, ctx: Ctx): Promise<NextResponse> {
  const { communityId, id } = await ctx.params;
  const guard = await requireCommunityMemberForOpportunities(communityId);
  if (guard.error) return guard.error;

  const rate = await enforceRateLimits(applyChecks(guard.memberId));
  if (!rate.allowed) {
    return NextResponse.json(
      { error: rate.code },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  const body = await parseJsonBody(req);
  const parsed = applyOpportunitySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  const note = blankToNull(parsed.data.note);
  const now = new Date();

  try {
    const created = await withOpportunityTxRetry(() =>
      prisma.$transaction(async (tx) => {
        const locks = await acquireOpportunityWriteLocks(tx, {
          communityId,
          memberId: guard.memberId,
          opportunityId: id,
        });
        const c = locks.community;
        if (!c || c.role !== "BRAND" || c.orgType !== "COMMUNITY" || !c.opportunitiesEnabled) {
          throw notFound("opportunities_disabled");
        }
        if (!locks.membership) throw forbidden("not_a_member");
        const opp = locks.opportunity;
        if (!opp) throw notFound("not_found");

        // Eligibility re-checked UNDER the opportunity lock (never a pure
        // pre-check): status OPEN, unexpired, room against the live accepted
        // count — so it can't race an accept that fills the last slot.
        if (opp.status !== "OPEN") throw conflict("already_closed");
        if (opp.deadline !== null && opp.deadline.getTime() < now.getTime()) {
          throw conflict("deadline_passed");
        }
        const acceptedCount = await countAcceptedApplications(tx, id);
        if (opp.slots !== null && acceptedCount >= opp.slots) {
          throw conflict("slots_full");
        }

        return tx.communityOpportunityApplication.create({
          data: {
            opportunityId: id,
            communityId,
            applicantId: guard.memberId,
            status: "PENDING",
            note,
          },
          select: { id: true, status: true, createdAt: true },
        });
      }),
    );

    return NextResponse.json(
      { application: { id: created.id, status: created.status } },
      { status: 201 },
    );
  } catch (err) {
    if (isP2002(err)) {
      return NextResponse.json({ error: "already_applied" }, { status: 409 });
    }
    if (isOpportunityHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

export const POST = withJsonErrorBoundary(
  "community/[communityId]/opportunities/[id]/applications POST",
  handlePost,
);
