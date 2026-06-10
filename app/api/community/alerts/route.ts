/**
 * GET /api/community/alerts
 *
 * Creator trend alerts for the COMMUNITY workspace — identical contract to
 * /api/brand/alerts, filtered to the leader's org id. Rows were computed
 * MONEY-FREE on the all-content lens (every member post across all their
 * brands — see worker/creator-trend-alerts.ts); this route reads no pay
 * columns either.
 *
 * Guarded by `requireCommunityLeader()` (DB-verified COMMUNITY orgType — a
 * brand org gets 403). Impersonation ("View as") does NOT block reads: the
 * mutation guard only covers non-GET requests.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  ALERT_DEFAULT_LIMIT,
  listCreatorTrendAlerts,
} from "@/lib/alerts/creator-trends/queries";

const querySchema = z.object({
  status: z.enum(["unread", "all"]).default("all"),
  group: z.enum(["all", "wins", "needs-attention"]).default("all"),
  creatorId: z.string().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).default(ALERT_DEFAULT_LIMIT),
  includeDismissed: z.enum(["true", "false"]).default("false"),
});

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const parsed = querySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid query parameters" },
      { status: 400 },
    );
  }
  const q = parsed.data;

  const response = await listCreatorTrendAlerts(leader.communityId, {
    status: q.status,
    group: q.group,
    creatorId: q.creatorId,
    page: q.page,
    limit: q.limit,
    includeDismissed: q.includeDismissed === "true",
  });

  return NextResponse.json(response);
}
