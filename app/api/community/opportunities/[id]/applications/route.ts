/**
 * Leader per-opportunity application queue — GET.
 *
 * Guard: `requireCommunityLeader()` → 404 flag-off. Ownership is enforced by
 * scoping the parent lookup to (id, communityId): a cross-tenant / foreign
 * opportunity id → 404 before any application row is read. Keyset paginated
 * (createdAt DESC, id DESC), optional `status` filter. Exposes applicant
 * name/image + note + status only — never email (LEADER_APPLICATION_SELECT).
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { findOwnedOpportunity } from "@/lib/community/opportunities/queries";
import {
  LEADER_APPLICATION_SELECT,
  mapLeaderApplication,
} from "@/lib/community/opportunities/application-dto";
import {
  applicationsListQuerySchema,
  searchParamsToObject,
} from "@/lib/community/opportunities/schemas";
import {
  KEYSET_ORDER_BY,
  PAGE_SIZE,
  decodeKeysetCursor,
  keysetWhere,
  paginate,
} from "@/lib/community/opportunities/cursor";

type Ctx = { params: Promise<{ id: string }> };

async function handleGet(req: Request, ctx: Ctx): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  if (!leader.opportunitiesEnabled) {
    return NextResponse.json({ error: "opportunities_disabled" }, { status: 404 });
  }
  const { id } = await ctx.params;

  // Ownership: cross-tenant / foreign id → 404 (never leaks another org's queue).
  const owned = await findOwnedOpportunity(leader.communityId, id);
  if (!owned) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const url = new URL(req.url);
  const parsed = applicationsListQuerySchema.safeParse(
    searchParamsToObject(url.searchParams),
  );
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  }
  const { status, cursor } = parsed.data;
  const decoded = cursor ? decodeKeysetCursor(cursor) : null;
  if (cursor && !decoded) {
    return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  }

  const rows = await prisma.communityOpportunityApplication.findMany({
    where: {
      opportunityId: id,
      communityId: leader.communityId,
      ...(status ? { status } : {}),
      ...(keysetWhere(decoded) ?? {}),
    },
    select: LEADER_APPLICATION_SELECT,
    orderBy: KEYSET_ORDER_BY,
    take: PAGE_SIZE + 1,
  });

  const { page, nextCursor } = paginate(rows);
  return NextResponse.json({
    applications: page.map(mapLeaderApplication),
    nextCursor,
  });
}

export const GET = withJsonErrorBoundary(
  "community/opportunities/[id]/applications GET",
  handleGet,
);
