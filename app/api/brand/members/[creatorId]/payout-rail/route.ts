/**
 * PATCH /api/brand/members/[creatorId]/payout-rail
 *
 * Auto-payout override on the brand↔creator membership
 * (BrandMembership.autoPayoutOverride):
 *   autoPayout: true | false | null  (null = inherit the brand default;
 *               false = calculate only — this creator's payments land in the
 *               manual bucket at close, BEFORE any rail prerequisite gating)
 *
 * Owner directive (2026-07-23): "The creator on their end should be able to
 * set up their payment method. On the brand side it shouldn't be set. It
 * should be set on the creator side." This endpoint used to ALSO write
 * `payoutRailOverride` (which provider); that write path is REMOVED —
 * a `rail` key in the body is rejected 403, even null, even from an OWNER.
 * The creator-scoped replacement is PATCH /api/creator/payout-rail/[brandId]
 * (components/creator/PayoutInfoCard.tsx). `autoPayout` (whether the brand
 * automatically DISPATCHES money at all, independent of which provider) is
 * still a brand risk-control decision and stays here.
 *
 * Guards (money-config seam — mirrors PATCH /api/brand/payout-method exactly):
 *  - requireBrandSession — the write targets the SESSION's brandId only;
 *  - OWNER-only — a VA seat must not redirect where a creator's money flows;
 *  - guardAdminImpersonation — act-as must not change payout routing;
 *  - blockIfCommunityOrg — community orgs are metrics-only, no payouts;
 *  - membership existence — 404 when this creator is not in the brand's roster
 *    (no probing foreign creator ids).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  autoPayout: z.boolean().nullable(),
});

type Params = { params: Promise<{ creatorId: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // OWNER-only: changing where a creator's money flows is a money-config action.
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can change a creator's payout settings" },
      { status: 403 },
    );
  }

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  const { creatorId } = await params;

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Reject a `rail` key outright — even null, even from an OWNER. Payout
  // method is set by the creator now (PATCH /api/creator/payout-rail/[brandId]);
  // the brand has no server-side write path to it anymore, full stop.
  if (json && typeof json === "object" && "rail" in (json as object)) {
    return NextResponse.json(
      { error: "Payout method is set by the creator, not the brand" },
      { status: 403 },
    );
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "autoPayout is required and must be a boolean or null" },
      { status: 400 },
    );
  }
  const { autoPayout } = parsed.data;

  // The override lives on the membership row — 404 when the creator is not in
  // this brand's roster (same "not found" shape for foreign/unknown ids).
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: brandId!, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  const updated = await prisma.brandMembership.update({
    where: { id: membership.id },
    data: { autoPayoutOverride: autoPayout },
    select: { autoPayoutOverride: true },
  });

  return NextResponse.json({
    ok: true,
    autoPayout: updated.autoPayoutOverride,
  });
}
