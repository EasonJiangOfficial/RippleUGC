/**
 * Member Opportunities tree — GET (browse) + POST (submit a referral).
 *
 * PATH-bound communityId: `requireCommunityMemberForOpportunities(communityId)`
 * runs FIRST and binds the community before any lookup (a member of B can NEVER
 * read/write community A). It 404s a non-community/disabled org and 403s a
 * non-member (membership checked before the flag → no flag leak).
 *
 * GET  — only `(OPEN AND unexpired)` OR the viewer's OWN `(PENDING|REJECTED)`
 *        referral (Q2 badge). MEMBER_OPPORTUNITY_SELECT → ALWAYS
 *        mapMemberOpportunity (the wire NEVER carries a foreign postedByUserId,
 *        C1). Enriched with `myApplication` + derived `full`.
 * POST — referral: kind hard-set REFERRAL, status hard-set PENDING (client
 *        kind/status ignored). Lock-order step 1→2 (community FOR SHARE →
 *        membership FOR UPDATE) — the membership lock is its serialization point
 *        against roster removal. Rate-limited.
 */
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireCommunityMemberForOpportunities } from "@/lib/community/opportunities/guard";
import {
  withJsonErrorBoundary,
  parseJsonBody,
} from "@/lib/api/json-boundary";
import {
  MEMBER_OPPORTUNITY_SELECT,
  mapMemberOpportunity,
} from "@/lib/community/opportunities/dto";
import {
  acquireOpportunityWriteLocks,
  withOpportunityTxRetry,
} from "@/lib/community/opportunities/lock-order";
import {
  createOpportunitySchema,
  memberListQuerySchema,
  searchParamsToObject,
} from "@/lib/community/opportunities/schemas";
import {
  KEYSET_ORDER_BY,
  PAGE_SIZE,
  decodeKeysetCursor,
  keysetWhere,
  paginate,
} from "@/lib/community/opportunities/cursor";
import { buildFilterWhere } from "@/lib/community/opportunities/filters";
import { buildCreateFields } from "@/lib/community/opportunities/write-data";
import {
  forbidden,
  isOpportunityHttpError,
  notFound,
} from "@/lib/community/opportunities/errors";
import {
  enforceRateLimits,
  referralChecks,
} from "@/lib/community/opportunities/rate-limits";

type Ctx = { params: Promise<{ communityId: string }> };

async function handleGet(req: Request, ctx: Ctx): Promise<NextResponse> {
  const { communityId } = await ctx.params;
  const guard = await requireCommunityMemberForOpportunities(communityId);
  if (guard.error) return guard.error;

  const url = new URL(req.url);
  const parsed = memberListQuerySchema.safeParse(
    searchParamsToObject(url.searchParams),
  );
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  }
  const { cursor, ...filters } = parsed.data;
  const decoded = cursor ? decodeKeysetCursor(cursor) : null;
  if (cursor && !decoded) {
    return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  }

  const now = new Date();
  const keyset = keysetWhere(decoded);
  const visibility: Prisma.CommunityOpportunityWhereInput = {
    OR: [
      {
        status: "OPEN",
        OR: [{ deadline: null }, { deadline: { gte: now } }],
      },
      {
        postedByUserId: guard.memberId,
        status: { in: ["PENDING", "REJECTED"] },
      },
    ],
  };

  const rows = await prisma.communityOpportunity.findMany({
    where: {
      communityId,
      ...buildFilterWhere(filters),
      AND: [visibility, ...(keyset ? [keyset] : [])],
    },
    select: MEMBER_OPPORTUNITY_SELECT,
    orderBy: KEYSET_ORDER_BY,
    take: PAGE_SIZE + 1,
  });

  const { page, nextCursor } = paginate(rows);
  const ids = page.map((r) => r.id);

  // Enrich with the viewer's own application status + derived `full`. Bounded to
  // one page of ids (≤ PAGE_SIZE).
  const [myApps, acceptedGroups] =
    ids.length === 0
      ? [[], []]
      : await Promise.all([
          prisma.communityOpportunityApplication.findMany({
            where: { opportunityId: { in: ids }, applicantId: guard.memberId },
            select: { opportunityId: true, status: true },
          }),
          prisma.communityOpportunityApplication.groupBy({
            by: ["opportunityId"],
            where: { opportunityId: { in: ids }, status: "ACCEPTED" },
            _count: { _all: true },
          }),
        ]);

  const myByOpp = new Map(myApps.map((a) => [a.opportunityId, a.status]));
  const acceptedByOpp = new Map(
    acceptedGroups.map((g) => [g.opportunityId, g._count._all]),
  );

  const opportunities = page.map((row) => {
    const dto = mapMemberOpportunity(row, guard.memberId, now);
    const acceptedCount = acceptedByOpp.get(row.id) ?? 0;
    const full = row.slots !== null && acceptedCount >= row.slots;
    const myStatus = myByOpp.get(row.id);
    return {
      ...dto,
      full,
      myApplication: myStatus ? { status: myStatus } : null,
    };
  });

  return NextResponse.json({ opportunities, nextCursor });
}

async function handlePost(req: Request, ctx: Ctx): Promise<NextResponse> {
  const { communityId } = await ctx.params;
  const guard = await requireCommunityMemberForOpportunities(communityId);
  if (guard.error) return guard.error;

  const rate = await enforceRateLimits(referralChecks(guard.memberId));
  if (!rate.allowed) {
    return NextResponse.json(
      { error: rate.code },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  const body = await parseJsonBody(req);
  const parsed = createOpportunitySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  const fields = buildCreateFields(parsed.data);

  try {
    const created = await withOpportunityTxRetry(() =>
      prisma.$transaction(async (tx) => {
        const locks = await acquireOpportunityWriteLocks(tx, {
          communityId,
          memberId: guard.memberId,
        });
        const c = locks.community;
        if (!c || c.role !== "BRAND" || c.orgType !== "COMMUNITY" || !c.opportunitiesEnabled) {
          throw notFound("opportunities_disabled");
        }
        if (!locks.membership) throw forbidden("not_a_member");

        return tx.communityOpportunity.create({
          data: {
            communityId,
            postedByUserId: guard.memberId,
            // Client kind/status ignored — hard-set server-side (F11/§3.3¹).
            kind: "REFERRAL",
            status: "PENDING",
            ...fields,
          },
          select: MEMBER_OPPORTUNITY_SELECT,
        });
      }),
    );

    return NextResponse.json(
      { opportunity: mapMemberOpportunity(created, guard.memberId) },
      { status: 201 },
    );
  } catch (err) {
    if (isOpportunityHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

export const GET = withJsonErrorBoundary(
  "community/[communityId]/opportunities GET",
  handleGet,
);
export const POST = withJsonErrorBoundary(
  "community/[communityId]/opportunities POST",
  handlePost,
);
