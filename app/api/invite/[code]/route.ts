/**
 * GET /api/invite/[code] — public endpoint for the shareable invite-code
 * landing page. Resolves a brand campaign by its invite code and returns the
 * brand + campaign display info so logged-out visitors see a branded page.
 *
 * This is the CODE-based counterpart to /api/invites/[token] (the per-email
 * magic link). Joining is performed by the creator via POST /api/campaigns/connect.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveBrandLogo } from "@/lib/brand-logo";
import { toNumOrNull } from "@/lib/money";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ code: string }> },
) {
  const { code } = await ctx.params;

  if (!code || code.trim().length < 4) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  const campaign = await prisma.campaign.findUnique({
    where: { inviteCode: code.trim() },
    select: {
      paymentPerVideo: true,
      brandId: true,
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

  if (!campaign || !campaign.brandId || !campaign.brand) {
    return NextResponse.json(
      { error: "This invite link is invalid or has expired." },
      { status: 404 },
    );
  }

  const brandLogoUrl = await resolveBrandLogo(campaign.brand.brandLogo ?? null);

  return NextResponse.json({
    invite: {
      code: code.trim(),
      brand: {
        id: campaign.brand.id,
        brandName:
          campaign.brand.brandName ?? campaign.brand.name ?? "Brand",
        brandLogo: brandLogoUrl,
        brandColors: campaign.brand.brandColors ?? null,
      },
      campaign: {
        paymentPerVideo: toNumOrNull(campaign.paymentPerVideo),
      },
    },
  });
}
