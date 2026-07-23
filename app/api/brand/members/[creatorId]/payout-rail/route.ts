/**
 * PATCH /api/brand/members/[creatorId]/payout-rail
 *
 * Per-creator payout prefs on the brand↔creator membership
 * (BrandMembership.payoutRailOverride / autoPayoutOverride):
 *   rail:       "STRIPE_CONNECT" | "WISE" | null  (null = inherit the brand default)
 *   autoPayout: true | false | null               (null = inherit the brand default;
 *               false = calculate only — this creator's payments land in the
 *               manual bucket at close, BEFORE any rail prerequisite gating)
 * At least one field is required; omitted fields are left unchanged.
 *
 * Guards (money-config seam — mirrors PATCH /api/brand/payout-method exactly):
 *  - requireBrandSession — the write targets the SESSION's brandId only;
 *  - OWNER-only — a VA seat must not redirect where a creator's money flows;
 *  - guardAdminImpersonation — act-as must not change payout routing;
 *  - blockIfCommunityOrg — community orgs are metrics-only, no payouts;
 *  - launch gate + Wise prerequisite — overriding a creator to WISE requires the
 *    brand to pass the Wise launch gate AND have a CONNECTED Wise integration
 *    (same server-side enforcement as selecting WISE brand-wide);
 *  - membership existence — 404 when this creator is not in the brand's roster
 *    (no probing foreign creator ids).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";
import { prisma } from "@/lib/prisma";

const bodySchema = z
  .object({
    rail: z.enum(["STRIPE_CONNECT", "WISE"]).nullable().optional(),
    autoPayout: z.boolean().nullable().optional(),
  })
  .refine((b) => b.rail !== undefined || b.autoPayout !== undefined, {
    message: "rail or autoPayout is required",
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
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          "rail must be STRIPE_CONNECT, WISE, or null; autoPayout must be a boolean or null",
      },
      { status: 400 },
    );
  }
  const { rail, autoPayout } = parsed.data;

  // Overriding a creator ONTO the Wise rail is a Wise rail selection — same
  // launch gate + CONNECTED-integration prerequisite as the brand-wide PATCH.
  if (rail === "WISE") {
    try {
      await assertPayoutLaunchAllowed(brandId!, "WISE");
    } catch (err) {
      if (err instanceof PayoutLaunchBlockedError) {
        return NextResponse.json(
          { error: err.message, reason: err.reason },
          { status: 403 },
        );
      }
      throw err;
    }
    const integration = await prisma.paymentIntegration.findFirst({
      where: { brandId: brandId!, provider: "WISE", status: "CONNECTED" },
      select: { id: true },
    });
    if (!integration) {
      return NextResponse.json(
        { error: "Connect Wise before assigning it to a creator" },
        { status: 400 },
      );
    }
  }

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
    data: {
      ...(rail !== undefined ? { payoutRailOverride: rail } : {}),
      ...(autoPayout !== undefined ? { autoPayoutOverride: autoPayout } : {}),
    },
    select: { payoutRailOverride: true, autoPayoutOverride: true },
  });

  return NextResponse.json({
    ok: true,
    rail: updated.payoutRailOverride,
    autoPayout: updated.autoPayoutOverride,
  });
}
