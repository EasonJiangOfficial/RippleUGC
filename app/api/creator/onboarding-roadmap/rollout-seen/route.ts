import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { routeHandler } from "@/lib/api/json-boundary";

const input = z.object({ version: z.string().datetime() }).strict();
/** Called after the roadmap mounts. This receipt never changes task progress. */
async function postHandler(req: Request) {
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const acting = await resolveActingUserId();
  if (acting.error) return acting.error;
  if (acting.impersonating) return NextResponse.json({ error: "View-as sessions are read only." }, { status: 403 });
  const body = input.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "A rollout version is required." }, { status: 400 });
  const offer = new Date(body.data.version);
  const now = new Date();
  if (offer > now) return NextResponse.json({ error: "This rollout has not started." }, { status: 409 });
  // One conditional write handles retries and newer-rollout races. A stale tab
  // cannot acknowledge a different offer or consume it before a real choice.
  await prisma.user.updateMany({
    where: {
      id: acting.actingUserId!, role: "CREATOR", isCoachingAccount: false,
      plan: { not: "ADMIN" }, adminRole: "USER", adminCapabilities: { isEmpty: true },
      teamMemberships: { none: { role: { in: ["EDITOR", "HEAD_EDITOR", "VA"] } } },
      creatorTrialOfferAt: offer,
      AND: [
        { OR: [{ creatorTrialAcceptedAt: { not: null } }, { creatorTrialCompletedAt: { not: null } }] },
        { OR: [{ roadmapRolloutSeenOfferAt: null }, { roadmapRolloutSeenOfferAt: { not: offer } }] },
      ],
    },
    data: { roadmapRolloutSeenOfferAt: offer },
  });
  const current = await prisma.user.findFirst({
    where: { id: acting.actingUserId!, creatorTrialOfferAt: offer, OR: [{ creatorTrialAcceptedAt: { not: null } }, { creatorTrialCompletedAt: { not: null } }] },
    select: { roadmapRolloutSeenOfferAt: true },
  });
  if (!current?.roadmapRolloutSeenOfferAt || current.roadmapRolloutSeenOfferAt.getTime() !== offer.getTime()) {
    return NextResponse.json({ error: "The rollout visit could not be saved. Refresh and try again." }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
export const POST = routeHandler("creator/onboarding-roadmap/rollout-seen POST", postHandler);
