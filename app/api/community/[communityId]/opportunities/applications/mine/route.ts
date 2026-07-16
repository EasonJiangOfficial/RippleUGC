/**
 * Member "my applications" — GET.
 *
 * PATH-bound communityId (guard first). Own applications ONLY
 * (`applicantId === memberId`). Carries the PARENT opportunity's public display
 * fields (title/deadline/status/effectiveStatus) so a closed/expired parent
 * still renders in the Applied view — but never a foreign `postedByUserId` or
 * any other applicant (MINE_APPLICATION_SELECT, C1). Keyset paginated.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityMemberForOpportunities } from "@/lib/community/opportunities/guard";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  MINE_APPLICATION_SELECT,
  mapMineApplication,
} from "@/lib/community/opportunities/application-dto";
import {
  mineQuerySchema,
  searchParamsToObject,
} from "@/lib/community/opportunities/schemas";
import {
  KEYSET_ORDER_BY,
  PAGE_SIZE,
  decodeKeysetCursor,
  keysetWhere,
  paginate,
} from "@/lib/community/opportunities/cursor";

type Ctx = { params: Promise<{ communityId: string }> };

async function handleGet(req: Request, ctx: Ctx): Promise<NextResponse> {
  const { communityId } = await ctx.params;
  const guard = await requireCommunityMemberForOpportunities(communityId);
  if (guard.error) return guard.error;

  const url = new URL(req.url);
  const parsed = mineQuerySchema.safeParse(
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
      communityId,
      applicantId: guard.memberId,
      ...(status ? { status } : {}),
      ...(keysetWhere(decoded) ?? {}),
    },
    select: MINE_APPLICATION_SELECT,
    orderBy: KEYSET_ORDER_BY,
    take: PAGE_SIZE + 1,
  });

  const now = new Date();
  const { page, nextCursor } = paginate(rows);
  return NextResponse.json({
    // viewer = the acting member; the nested opportunity is stripped through the
    // ONE mapMemberOpportunity boundary (CJ-3).
    applications: page.map((r) => mapMineApplication(r, guard.memberId, now)),
    nextCursor,
  });
}

export const GET = withJsonErrorBoundary(
  "community/[communityId]/opportunities/applications/mine GET",
  handleGet,
);
