/**
 * DELETE /api/brand/messaging/[platform] — disconnect DISCORD or SLACK on
 * the brand's master campaign. OWNER only.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandOwner } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";

type Platform = "DISCORD" | "SLACK";

function normalizePlatform(raw: string): Platform | null {
  const upper = raw.toUpperCase();
  if (upper === "DISCORD" || upper === "SLACK") return upper;
  return null;
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
) {
  const session = await requireBrandOwner();
  if (session.error) return session.error;

  const { platform: rawPlatform } = await params;
  const platform = normalizePlatform(rawPlatform);
  if (!platform) {
    return NextResponse.json({ error: "Invalid platform" }, { status: 400 });
  }

  const campaign = await getOrCreateBrandCampaign(session.brandId);

  const integration = await prisma.campaignMessaging.findFirst({
    where: { campaignId: campaign.id, platform },
  });
  if (!integration) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  await prisma.campaignMessaging.delete({ where: { id: integration.id } });
  return NextResponse.json({ ok: true });
}
