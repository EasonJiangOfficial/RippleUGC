/**
 * Admin tool — sync inspiration sources for master campaign groups.
 *
 * POST /api/admin/inspiration/sync-group-inspiration
 *   Reconcile ALL groups (2+ members) — backfills InspirationSource links
 *   and campaign-derived niches for peers in the same master campaign.
 *
 * POST /api/admin/inspiration/sync-group-inspiration?masterCampaignId=<id>
 *   Reconcile a single master campaign group.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import {
  reconcileAllGroupInspirations,
  reconcileGroupInspiration,
} from "@/lib/brand-inspiration";
import { adminFanOutRateLimit } from "@/lib/admin/fanout-rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const limited = await adminFanOutRateLimit("sync-group-inspiration", userId, 3);
  if (limited) return limited;

  const masterCampaignId =
    req.nextUrl.searchParams.get("masterCampaignId")?.trim() || undefined;

  if (masterCampaignId) {
    const master = await prisma.campaign.findFirst({
      where: { id: masterCampaignId, archivedAt: null },
      select: { id: true, name: true, isMaster: true, masterCampaignId: true },
    });
    if (!master || master.masterCampaignId) {
      return NextResponse.json(
        { error: "Master UGC deal not found" },
        { status: 404 },
      );
    }
    const result = await reconcileGroupInspiration(masterCampaignId);
    return NextResponse.json({
      ok: true,
      scope: masterCampaignId,
      masterName: master.name,
      syncsRun: result.syncsRun,
    });
  }

  const result = await reconcileAllGroupInspirations();
  return NextResponse.json({ ok: true, scope: "all", ...result });
}

export const POST = routeHandler(
  "admin/inspiration/sync-group-inspiration POST",
  postHandler,
);
