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
 *
 * MASTER TOGGLE: when the org's `alertsEnabled` (Settings → Features) is
 * false, Alerts is not in effect at all — return `{ disabled: true, alerts:
 * [], unreadCount: 0, total: 0, page: 1, limit }` (200, not an error), the
 * same disabled-marker shape /api/brand/alerts uses. See
 * worker/creator-trend-alerts.ts etc. for the generation-side gate.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  ALERT_DEFAULT_LIMIT,
  listOrgTrendAlerts,
} from "@/lib/alerts/org-trend-feed";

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

  const org = await prisma.user.findUnique({
    where: { id: leader.communityId },
    select: { alertsEnabled: true },
  });
  if (!org?.alertsEnabled) {
    return NextResponse.json({
      disabled: true,
      alerts: [],
      unreadCount: 0,
      total: 0,
      page: 1,
      limit: ALERT_DEFAULT_LIMIT,
    });
  }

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

  const response = await listOrgTrendAlerts(leader.communityId, {
    status: q.status,
    group: q.group,
    creatorId: q.creatorId,
    page: q.page,
    limit: q.limit,
    includeDismissed: q.includeDismissed === "true",
  });

  return NextResponse.json(response);
}
