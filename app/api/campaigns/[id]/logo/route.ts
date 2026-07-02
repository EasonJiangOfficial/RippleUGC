/**
 * GET /api/campaigns/[id]/logo — serve a campaign's logo (owner-scoped).
 *
 * Signs the stored storage path and redirects. Scoped to the requesting
 * creator's own campaigns. A grouped replica stores the MASTER's storage
 * path (logo propagation), so this resolves the shared master logo for
 * every member.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { createSignedDownloadUrl } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { logo: true },
  });
  if (!campaign?.logo) {
    return NextResponse.json({ error: "No campaign logo" }, { status: 404 });
  }
  if (campaign.logo.startsWith("http://") || campaign.logo.startsWith("https://")) {
    return NextResponse.redirect(campaign.logo);
  }
  try {
    const signed = await createSignedDownloadUrl(campaign.logo);
    return NextResponse.redirect(signed);
  } catch (err) {
    console.error("[CampaignLogo owner] sign failed:", err);
    return NextResponse.json({ error: "Could not load logo" }, { status: 500 });
  }
}
