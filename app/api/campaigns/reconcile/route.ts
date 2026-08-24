/**
 * Downgrade reconcile endpoint.
 *
 * GET  /api/campaigns/reconcile
 *   Returns the user's reconcile status (whether they're over the cap, the new
 *   limit, how many they must archive) PLUS the list of their ACTIVE campaigns
 *   enriched with activity (post count, last post, connected accounts) so the
 *   chooser UI can help the user decide which to KEEP.
 *
 * POST /api/campaigns/reconcile
 *   Body: { keepIds: string[] }
 *   Keeps the selected campaigns (exactly the new cap) and ARCHIVES the rest.
 *   Server-authoritative: `reconcileDowngrade` requires the user to actually be
 *   OVER their effective plan cap (a real downgrade) before archiving anything,
 *   and validates ownership + that the kept count equals the plan cap — so a
 *   tampered or curious client can't archive (+ falsely DOWNGRADE-stamp) their
 *   own active campaigns while under the limit, keep more than the plan allows,
 *   over-archive past the overflow, or touch someone else's campaign. Any of
 *   those is rejected with a 400 and no write.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import {
  getReconcileStatus,
  reconcileDowngrade,
} from "@/lib/campaign-archive";

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const status = await getReconcileStatus(userId!);
  if (!status) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // Enrich the user's OWN active campaigns with the signal a creator needs to
  // decide which to keep: how many posts, when they last posted, and which
  // accounts are connected. Only own campaigns are keep-candidates — joined
  // brand/community program replicas (masterCampaignId set) don't count toward
  // the cap and must never appear here (owner bug 2026-07-02).
  const campaignRows = await prisma.campaign.findMany({
    where: { userId: userId!, archivedAt: null, masterCampaignId: null },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      color: true,
      description: true,
      createdAt: true,
      // brandId feeds the org-root filter below (dual-account F1). Not exposed.
      brandId: true,
      // LIVE accounts only. A cross-provider reconnect soft-retires the
      // superseded row but now KEEPS its `campaignId` (the pay cycle needs the
      // link — see lib/accounts/retire-superseded.ts), so `campaignId` alone no
      // longer implies "live". Without this the creator sees one handle twice.
      connectedAccounts: {
        where: { disconnectedAt: null },
        select: { id: true, platform: true, username: true },
      },
      _count: { select: { scheduledPosts: true } },
      scheduledPosts: {
        orderBy: { scheduledAt: "desc" },
        take: 1,
        select: { scheduledAt: true },
      },
    },
  });

  // Dual-account F1 (task #75 D3): the org's ROOT program campaign
  // (userId === brandId) is not a creator campaign and must never appear as a
  // keep-candidate in the downgrade chooser. Filter it out with the shared
  // predicate before enriching. No-op for pure creators.
  const campaigns = campaignRows.filter(
    (c) => !isOrgRootBrandCampaign({ userId: userId!, brandId: c.brandId }),
  );

  const enriched = campaigns.map((c) => ({
    id: c.id,
    name: c.name,
    color: c.color,
    description: c.description,
    createdAt: c.createdAt,
    accountCount: c.connectedAccounts.length,
    accounts: c.connectedAccounts,
    postCount: c._count.scheduledPosts,
    lastPostAt: c.scheduledPosts[0]?.scheduledAt ?? null,
  }));

  return NextResponse.json({ ...status, campaigns: enriched });
}

const bodySchema = z.object({
  keepIds: z.array(z.string().min(1)).max(50),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid keepIds" }, { status: 400 });
  }

  const result = await reconcileDowngrade(userId!, parsed.data.keepIds);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json({
    ok: true,
    archivedCount: result.archivedCount,
    keptCount: result.keptCount,
  });
}
