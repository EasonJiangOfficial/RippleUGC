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

  // ⛳ PLAN TIER ONLY, SO THERE IS NOTHING LEFT TO COUNT. Owner, 2026-08-27:
  // *"the auto editing isnt restricted to boosted campaigns … its restricted to
  // plan tier"*.
  //
  // This used to fall through to a `campaign.count({ ...BOOSTED_CAMPAIGN_WHERE })`
  // and unlock editing for anyone holding a live boosted deal. That arm is gone
  // (see `lib/editor/lite-editing-lock.ts`), which also removes a database
  // round-trip from every render of a gated page.
  const plan = effectivePlan(user as EffectivePlanUser);
  if (isLiteEditingLocked(plan)) {
    redirect(PLAN_BILLING_HREF);
  }
}
