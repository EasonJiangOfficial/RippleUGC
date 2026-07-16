/**
 * Leader Opportunities board — GET (moderation board) + POST (create).
 *
 * Guard: `requireCommunityLeader()` (session-resolved communityId, NEVER a
 * client value) → 404 when the org's Opportunities flag is off (plan §3.2).
 *
 * GET  — per-tab `status` filter + accurate `counts:{open,pending,closed,rejected}`
 *        + keyset pagination (createdAt DESC, id DESC). Uses LEADER_OPPORTUNITY_SELECT
 *        (leader may see the submitter) → mapLeaderOpportunity (adds effectiveStatus
 *        + applicationCount).
 * POST — create (any kind) → forced OPEN + openedAt=now, under lock-order step 1
 *        (community FOR SHARE re-reads the flag → F5 invariant). Best-effort
 *        fan-out AFTER the tx commits.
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
  withOpportunityTxRetry,
} from "@/lib/community/opportunities/lock-order";
import {
  createOpportunitySchema,
  leaderListQuerySchema,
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
  isOpportunityHttpError,
  notFound,
} from "@/lib/community/opportunities/errors";
import {
  enforceRateLimits,
  postCreateChecks,
} from "@/lib/community/opportunities/rate-limits";
import { fanOutOpportunityOpen } from "@/lib/community/opportunities/notifications";

const STATUSES = ["OPEN", "PENDING", "CLOSED", "REJECTED"] as const;

async function handleGet(req: Request): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  if (!leader.opportunitiesEnabled) {
    return NextResponse.json({ error: "opportunities_disabled" }, { status: 404 });
  }

  const url = new URL(req.url);
  const parsed = leaderListQuerySchema.safeParse(
    searchParamsToObject(url.searchParams),
  );
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  }
  const { status, cursor, ...filters } = parsed.data;

  const decoded = cursor ? decodeKeysetCursor(cursor) : null;
  if (cursor && !decoded) {
    return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  }

  const filterWhere = buildFilterWhere(filters);
  const baseWhere = { communityId: leader.communityId, ...filterWhere };
  const listWhere = {
    ...baseWhere,
    ...(status ? { status } : {}),
    ...(keysetWhere(decoded) ?? {}),
  };

  const [rows, grouped] = await Promise.all([
    prisma.communityOpportunity.findMany({
      where: listWhere,
      select: LEADER_OPPORTUNITY_SELECT,
      orderBy: KEYSET_ORDER_BY,
      take: PAGE_SIZE + 1,
    }),
    prisma.communityOpportunity.groupBy({
      by: ["status"],
      where: baseWhere,
      _count: { _all: true },
    }),
  ]);

  const counts = { open: 0, pending: 0, closed: 0, rejected: 0 };
  for (const g of grouped) {
    const key = g.status.toLowerCase() as keyof typeof counts;
    if (key in counts) counts[key] = g._count._all;
  }

  const now = new Date();
  const { page, nextCursor } = paginate(rows);
  return NextResponse.json({
    opportunities: page.map((r) => mapLeaderOpportunity(r, now)),
    counts,
    nextCursor,
  });
}

async function handlePost(req: Request): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  if (!leader.opportunitiesEnabled) {
    return NextResponse.json({ error: "opportunities_disabled" }, { status: 404 });
  }

  const rate = await enforceRateLimits(
    postCreateChecks(leader.userId, leader.communityId),
  );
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
  const kind = parsed.data.kind ?? "OPPORTUNITY";
  const now = new Date();

  try {
    const created = await withOpportunityTxRetry(() =>
      prisma.$transaction(async (tx) => {
        const locks = await acquireOpportunityWriteLocks(tx, {
          communityId: leader.communityId,
        });
        const c = locks.community;
        if (!c || c.role !== "BRAND" || c.orgType !== "COMMUNITY" || !c.opportunitiesEnabled) {
          throw notFound("opportunities_disabled");
        }
        return tx.communityOpportunity.create({
          data: {
            communityId: leader.communityId,
            postedByUserId: leader.userId,
            kind,
            status: "OPEN",
            openedAt: now,
            ...fields,
          },
          select: LEADER_OPPORTUNITY_SELECT,
        });
      }),
    );

    // Best-effort fan-out AFTER commit — never blocks/aborts the create.
    await fanOutOpportunityOpen({
      communityId: leader.communityId,
      posterId: leader.userId,
      opportunityId: created.id,
      opportunityTitle: created.title,
    });

    return NextResponse.json(
      { opportunity: mapLeaderOpportunity(created, now) },
      { status: 201 },
    );
  } catch (err) {
    if (isOpportunityHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

export const GET = withJsonErrorBoundary("community/opportunities GET", handleGet);
export const POST = withJsonErrorBoundary("community/opportunities POST", handlePost);
