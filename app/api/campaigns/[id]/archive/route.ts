/**
 * POST   /api/campaigns/[id]/archive — DEACTIVATE (soft-archive) a campaign.
 * DELETE /api/campaigns/[id]/archive — REACTIVATE (restore) a campaign.
 *
 * Deactivating is a reversible, creator-initiated soft-archive. It reuses the
 * existing Campaign.archivedAt machinery (lib/campaign-archive.ts), so a
 * deactivated campaign automatically:
 *   - stops generating daily planner draft rows (ensureDailyRows filters
 *     archivedAt: null),
 *   - drops out of every "active" surface (the post planner active list, the
 *     Post-Now / draft campaign pickers, the sidebar list),
 *   - PAUSES its Drive-watch folder,
 * while its existing posts, views and earnings stay fully intact + visible
 * (the finances route keeps archived campaigns). Marked MANUAL so a later plan
 * re-upgrade never silently resurrects it.
 *
 * Reactivating is plan-cap aware: restoreCampaign refuses (409) when the user
 * is already at their active-campaign limit, surfacing an upgrade/archive hint.
 * The cap check + restore run under the creator's deal-cap lock (inside
 * restoreCampaign), the same lock a coach's create/restore takes.
 *
 * Owner-scoped: archiveCampaign/restoreCampaign only touch a row owned by the
 * resolved user, and the impersonation middleware blocks these non-GET writes
 * while a leader is viewing-as a member.
 */
import { NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { archiveCampaign, restoreCampaign } from "@/lib/campaign-archive";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;
  const { id } = await params;

  const res = await archiveCampaign(userId!, id);
  if (!res.ok) {
    return NextResponse.json(
      { error: "UGC Deal not found or already deactivated." },
      { status: 404 },
    );
  }
  return NextResponse.json({ ok: true, deactivated: true });
}

export const POST = routeHandler("campaigns/[id]/archive POST", postHandler);

async function deleteHandler(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;
  const { id } = await params;

  const res = await restoreCampaign(userId!, id);
  if (!res.ok) {
    // A plan-cap block carries an actionable message → 409; a missing/already-
    // active campaign → 404.
    return NextResponse.json(
      { error: res.error ?? "UGC Deal not found or already active." },
      { status: res.error ? 409 : 404 },
    );
  }
  return NextResponse.json({ ok: true, reactivated: true });
}

export const DELETE = routeHandler("campaigns/[id]/archive DELETE", deleteHandler);
