/**
 * Leader single-opportunity — PATCH (state transitions + field edits, §8) and
 * DELETE (parent-lock + application-count + delete in ONE tx, §2.5/§3.2).
 *
 * Guard: `requireCommunityLeader()` (session communityId) → 404 flag-off.
 * IDOR: the opportunity is locked scoped to (id, communityId) — a cross-tenant
 * id misses under the lock → 404 (a foreign leader NEVER mutates another org).
 * All mutations take the opportunity FOR UPDATE via lock-order step 1→3→4 and a
 * bounded retry. Illegal transition → 409 `invalid_transition`; full reopen →
 * 409 `slots_full`; DELETE with applications → 409 `has_applications`.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  withJsonErrorBoundary,
  parseJsonBody,
} from "@/lib/api/json-boundary";
import {
  LEADER_OPPORTUNITY_SELECT,
  mapLeaderOpportunity,
} from "@/lib/community/opportunities/dto";
import {
  acquireOpportunityWriteLocks,
  countAcceptedApplications,
  withOpportunityTxRetry,
} from "@/lib/community/opportunities/lock-order";
import { patchOpportunitySchema } from "@/lib/community/opportunities/schemas";
import { buildEditFields } from "@/lib/community/opportunities/write-data";
import { evaluateOpportunityPatch } from "@/lib/community/opportunities/state-machine";
import {
  OpportunityHttpError,
  conflict,
  isOpportunityHttpError,
  notFound,
} from "@/lib/community/opportunities/errors";
import {
  approveChecks,
  enforceRateLimits,
} from "@/lib/community/opportunities/rate-limits";
import { fanOutOpportunityOpen } from "@/lib/community/opportunities/notifications";

type Ctx = { params: Promise<{ id: string }> };

async function handlePatch(req: Request, ctx: Ctx): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  if (!leader.opportunitiesEnabled) {
    return NextResponse.json({ error: "opportunities_disabled" }, { status: 404 });
  }
  const { id } = await ctx.params;

  const body = await parseJsonBody(req);
  const parsed = patchOpportunitySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  // Approve/reopen (target OPEN) is the only rate-limited PATCH shape (plan §5).
  if (parsed.data.status === "OPEN") {
    const rate = await enforceRateLimits(
      approveChecks(leader.userId, leader.communityId),
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: rate.code },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
      );
    }
  }

  const now = new Date();
  const editData = buildEditFields(parsed.data);

  try {
    const result = await withOpportunityTxRetry(() =>
      prisma.$transaction(async (tx) => {
        const locks = await acquireOpportunityWriteLocks(tx, {
          communityId: leader.communityId,
          opportunityId: id,
        });
        const c = locks.community;
        if (!c || c.role !== "BRAND" || c.orgType !== "COMMUNITY" || !c.opportunitiesEnabled) {
          throw notFound("opportunities_disabled");
        }
        const opp = locks.opportunity;
        if (!opp) throw notFound("not_found");

        // openedAt is not part of the lock snapshot but is needed to gate
        // first-open fan-out; read it inside the tx (row is held FOR UPDATE).
        const extra = await tx.communityOpportunity.findUnique({
          where: { id },
          select: { openedAt: true },
        });
        const acceptedCount = await countAcceptedApplications(tx, id);

        const evaluated = evaluateOpportunityPatch(
          {
            status: opp.status,
            deadline: opp.deadline,
            slots: opp.slots,
            closeReason: opp.closeReason,
            openedAt: extra?.openedAt ?? null,
          },
          parsed.data,
          acceptedCount,
          leader.userId,
          now,
        );
        if (evaluated.kind === "error") {
          throw new OpportunityHttpError(evaluated.status, evaluated.code);
        }

        const finalData = { ...editData, ...evaluated.data };
        if (Object.keys(finalData).length === 0) {
          // No-op PATCH → 200 with the unchanged row (no side effects, §8).
          const current = await tx.communityOpportunity.findFirst({
            where: { id, communityId: leader.communityId },
            select: LEADER_OPPORTUNITY_SELECT,
          });
          return { row: current, fanOut: false as boolean };
        }

        const updated = await tx.communityOpportunity.update({
          where: { id },
          data: finalData,
          select: LEADER_OPPORTUNITY_SELECT,
        });
        return { row: updated, fanOut: evaluated.fanOut };
      }),
    );

    if (!result.row) throw notFound("not_found");

    if (result.fanOut) {
      await fanOutOpportunityOpen({
        communityId: leader.communityId,
        posterId: result.row.postedByUserId ?? leader.userId,
        opportunityId: result.row.id,
        opportunityTitle: result.row.title,
      });
    }

    return NextResponse.json({
      opportunity: mapLeaderOpportunity(result.row, now),
    });
  } catch (err) {
    if (isOpportunityHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

async function handleDelete(_req: Request, ctx: Ctx): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  if (!leader.opportunitiesEnabled) {
    return NextResponse.json({ error: "opportunities_disabled" }, { status: 404 });
  }
  const { id } = await ctx.params;

  try {
    await withOpportunityTxRetry(() =>
      prisma.$transaction(async (tx) => {
        const locks = await acquireOpportunityWriteLocks(tx, {
          communityId: leader.communityId,
          opportunityId: id,
        });
        const c = locks.community;
        if (!c || c.role !== "BRAND" || c.orgType !== "COMMUNITY" || !c.opportunitiesEnabled) {
          throw notFound("opportunities_disabled");
        }
        if (!locks.opportunity) throw notFound("not_found");

        // Count + delete under the SAME lock as Apply → a concurrently-returned
        // application can never be orphaned or cascade-destroyed (§2.5).
        const applicationCount = await tx.communityOpportunityApplication.count({
          where: { opportunityId: id },
        });
        if (applicationCount > 0) {
          throw conflict("has_applications");
        }
        await tx.communityOpportunity.delete({ where: { id } });
      }),
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (isOpportunityHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

export const PATCH = withJsonErrorBoundary(
  "community/opportunities/[id] PATCH",
  handlePatch,
);
export const DELETE = withJsonErrorBoundary(
  "community/opportunities/[id] DELETE",
  handleDelete,
);
