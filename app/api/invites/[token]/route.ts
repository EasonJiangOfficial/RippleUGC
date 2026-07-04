/**
 * GET /api/invites/[token] — public endpoint for the magic-link landing page
 * Returns invite details (brand + campaign) if the token is valid.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveBrandLogo } from "@/lib/brand-logo";
import { toNumOrNull } from "@/lib/money";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
  const { token } = await ctx.params;

  if (!token || token.length < 8) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  const invite = await prisma.brandInvite.findUnique({
    where: { token },
    include: {
      campaign: {
        select: {
          id: true,
          name: true,
          description: true,
          paymentPerVideo: true,
          viewBonuses: true,
          cpmRate: true,
          cpmViewUnit: true,
          cpmCapViews: true,
          cpmTiers: true,
          cpmMode: true,
          cpmMinViews: true,
          inviteCode: true,
        },
      },
      brand: {
        select: {
          id: true,
          brandName: true,
          brandLogo: true,
          brandColors: true,
          name: true,
        },
      },
    },
  });

  if (!invite) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  const now = new Date();
  const expired = invite.status === "PENDING" && invite.expiresAt < now;
  const brandLogoUrl = await resolveBrandLogo(invite.brand.brandLogo ?? null);

  return NextResponse.json({
    invite: {
      id: invite.id,
      email: invite.email,
      status: invite.status,
      expiresAt: invite.expiresAt.toISOString(),
      expired,
      brand: {
        id: invite.brand.id,
        brandName: invite.brand.brandName ?? invite.brand.name ?? "Brand",
        brandLogo: brandLogoUrl,
        brandColors: invite.brand.brandColors ?? null,
      },
      campaign: invite.campaign
        ? {
            id: invite.campaign.id,
            name: invite.campaign.name,
            description: invite.campaign.description,
            paymentPerVideo: toNumOrNull(invite.campaign.paymentPerVideo),
            viewBonuses: invite.campaign.viewBonuses,
            cpmRate: toNumOrNull(invite.campaign.cpmRate),
            cpmViewUnit: invite.campaign.cpmViewUnit,
            cpmCapViews: invite.campaign.cpmCapViews,
            cpmTiers: invite.campaign.cpmTiers,
            cpmMode: invite.campaign.cpmMode,
            cpmMinViews: invite.campaign.cpmMinViews,
            inviteCode: invite.campaign.inviteCode,
          }
        : null,
    },
  });
}
