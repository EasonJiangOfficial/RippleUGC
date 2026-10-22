/**
 * Server page guard for the creator Editing destination.
 *
 * Owner, 2026-10-21: *"only availbe on max and pro plan unless assigned an
 * editor"*. PRO / MAX / ADMIN unlock; so does an EditorAssignment row on any
 * plan. LITE / FREE with no assigned editor redirect to billing. The rule is
 * `isLiteEditingLocked` (lib/editor/lite-editing-lock.ts).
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

  const plan = effectivePlan(user as EffectivePlanUser);
  if (!isLiteEditingLocked(plan)) return;
  // Only a locked plan pays for the assignment lookup.
  const assignment = await prisma.editorAssignment.findFirst({
    where: { creatorUserId: userId },
    select: { id: true },
  });
  if (isLiteEditingLocked(plan, assignment !== null)) {
    redirect(PLAN_BILLING_HREF);
  }
}
