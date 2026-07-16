/**
 * GET /api/brand/alerts
 *
 * Creator trend alerts for the BRAND workspace, computed nightly on the brand
 * lens (this brand's campaigns only, marked-irrelevant posts excluded — see
 * worker/creator-trend-alerts.ts). Query params:
 *
 *   ?status=unread|all          (default all; unread ⇒ readAt+dismissedAt null)
 *   &group=all|wins|needs-attention
 *   &creatorId=<id>
 *   &page=1&limit=20            (limit clamped to 50; invalid page/limit → 400)
 *   &includeDismissed=true      (status=all otherwise excludes dismissed)
 *
 * Only alerts triggered in the last 14 days are returned (R10). Response:
 * `{ alerts, unreadCount, total, page, limit }` — `unreadCount` is the
 * org-wide badge number, independent of the filters.
 *
 * Guarded by `requireBrandSession()` (owner OR team seat); a COMMUNITY org is
 * rejected with 403 (DB-verified orgType — it has its own surface at
 * /api/community/alerts). All queries filter `brandId: session.brandId` — no
 * IDOR.
 *
 * MASTER TOGGLE: when the org's `alertsEnabled` (Settings → Features) is
 * false, Alerts is not in effect at all — return `{ disabled: true, alerts:
 * [], unreadCount: 0, total: 0, page: 1, limit }` (200, not an error) so the
 * client can render a distinct "disabled in settings" state instead of an
 * empty-org state. See worker/creator-trend-alerts.ts etc. for the
 * generation-side gate.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community/gating";
import {
  ALERT_DEFAULT_LIMIT,
  listOrgTrendAlerts,
} from "@/lib/alerts/org-trend-feed";

const querySchema = z.object({
  status: z.enum(["unread", "all"]).default("all"),
  group: z.enum(["all", "wins", "needs-attention"]).default("all"),
  creatorId: z.string().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  // Out-of-range numbers CLAMP (listCreatorTrendAlerts caps at 50);
  // non-numeric garbage is a 400 like every other malformed param.
  limit: z.coerce.number().int().min(1).default(ALERT_DEFAULT_LIMIT),
  includeDismissed: z.enum(["true", "false"]).default("false"),
});

export async function GET(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const blocked = await blockIfCommunityOrg(brand.brandId);
  if (blocked) return blocked;

  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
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

  const response = await listOrgTrendAlerts(brand.brandId, {
    status: q.status,
    group: q.group,
    creatorId: q.creatorId,
    page: q.page,
    limit: q.limit,
    includeDismissed: q.includeDismissed === "true",
  });

  return NextResponse.json(response);
}
