/**
 * Server page guard for the creator Editing destination.
 *
 * Same signal as the Boosted radio: `isExternalHandoffPlan` (PRO/MAX) unlocks.
 * A live boosted campaign (`fulfilment === BOOSTED` via BOOSTED_CAMPAIGN_WHERE)
 * also unlocks. Lite / FREE with only normal deals redirect to billing.
 */
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";
import { authOptions } from "@/lib/auth";
import { isLiteEditingLocked } from "@/lib/editor/lite-editing-lock";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";
import { prisma } from "@/lib/prisma";

export async function redirectIfLiteEditingLocked(): Promise<void> {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    redirect("/login");
    return;
  }

  const { userId } = await resolveEffectiveSession(session);
  if (!userId) {
    redirect("/login");
    return;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) {
    redirect("/login");
    return;
  }

  const plan = effectivePlan(user as EffectivePlanUser);
  if (!isLiteEditingLocked(plan, false)) return;

  const boostedCount = await prisma.campaign.count({
    where: { userId, ...BOOSTED_CAMPAIGN_WHERE },
  });
  if (isLiteEditingLocked(plan, boostedCount > 0)) {
    redirect(PLAN_BILLING_HREF);
  }
}
