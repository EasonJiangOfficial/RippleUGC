/**
 * GET /api/ultra/va-invites/[token] — public invite details for the VA
 * landing page (/va-invite/[token]).
 *
 * Relocated from /api/va/invites/[token] (Inc 9) — the /api/va/* middleware
 * blanket 403'd the invited person before they held a VA seat. Lookup is by
 * SHA-256 digest of the URL token (raw tokens are never stored), and the
 * response is minimized: no creator email, only the display name the invite
 * email already showed.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  EFFECTIVE_PLAN_SELECT,
  isProTierFeatureEligible,
  type EffectivePlanUser,
} from "@/lib/plan";
import { hashInviteToken } from "@/lib/va/invite-token";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ token: string }> },
) {
  const { token } = await ctx.params;

  const invite = await prisma.vaInvite.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    include: {
      creator: { select: { name: true, ...EFFECTIVE_PLAN_SELECT } },
    },
  });

  if (!invite) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  const expired = invite.expiresAt < new Date();
  const accepted = Boolean(invite.acceptedAt);
  // ENTITLEMENT, resolved (spec Q17: the managed service is implemented in PRO
  // and MAX). NOT the raw column — 135 of production's 140 MAX rows are
  // trial-created and a lapsed trial still STORES `MAX` while resolving to FREE,
  // so a raw read would keep an expired trial's invite live.
  //
  // isProTierFeatureEligible, NOT a raw isProTierPlan(effectivePlan(...)) check
  // (2026-08-15 fix): effectivePlan resolves an ACTIVE trial to MAX too, and a
  // free-trial user is not entitled to a real human VA — see that predicate's
  // docblock (lib/plan-entitlement.ts).
  const creatorStillEntitled = isProTierFeatureEligible(
    invite.creator as EffectivePlanUser,
  );

  return NextResponse.json({
    invite: {
      id: invite.id,
      vaEmail: invite.vaEmail,
      expiresAt: invite.expiresAt.toISOString(),
      acceptedAt: invite.acceptedAt?.toISOString() ?? null,
      expired,
      accepted,
      creatorStillEntitled,
      creator: {
        name: invite.creator.name,
      },
    },
  });
}
