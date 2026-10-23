/**
 * GET /api/refresh/tags/assignments?campaignId= — tag labels per inspiration target
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { listCampaignTagAssignments } from "@/lib/refresh/tag-queries";

const querySchema = z.object({
  campaignId: z.string().min(1, "campaignId is required"),
});

export async function GET(req: NextRequest) {
  // Admin-only — the user-side tag UI was removed; see tags/route.ts (FIX 5).
  const { error: adminError } = await requireAdmin("page:refresh-tags");
  if (adminError) return adminError;

  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const parsed = querySchema.safeParse({
    campaignId: req.nextUrl.searchParams.get("campaignId") ?? "",
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const campaign = await prisma.campaign.findFirst({
    where: { id: parsed.data.campaignId, userId: userId! },
    // brandId/userId/masterCampaignId feed the impersonation tenant guard below.
    select: { id: true, brandId: true, userId: true, masterCampaignId: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): tag assignments are the acting user's
  // private tag labels applied to a campaign's inspiration targets. Under
  // "View as" only expose them for a campaign OWNED by the bound org
  // (`scopeOrgId`) — never a campaign M owns under another brand. 404 (this
  // route's not-owned style). No-op off-impersonation → self-access byte-identical.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  const assignments = await listCampaignTagAssignments(userId!, parsed.data.campaignId);
  return NextResponse.json({ assignments });
}
