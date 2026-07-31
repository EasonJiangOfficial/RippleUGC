/**
 * Gating + budget for Video Feedback. MAX-plan and above (ULTRA/ADMIN) only,
 * with a per-user monthly scan cap so COGS stays bounded (10 × $0.50 = $5/mo
 * per heavy Max user at $49/mo). The feature flag is the global kill-switch.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  effectivePlan,
  EFFECTIVE_PLAN_SELECT,
  type EffectivePlanUser,
} from "@/lib/plan";
import { SAPIENT_FEEDBACK_ENABLED } from "@/lib/feature-flags";
import type { Plan } from "@/lib/plan-features";
import { isMaxTierPlan } from "@/lib/plan";

/** Monthly scan cap by effective plan (ADMIN unlimited). */
export const SAPIENT_MONTHLY_SCAN_CAP = 10;

interface SapientAccessOk {
  userId: string;
  plan: Plan;
  isAdmin: boolean;
  error: null;
}
interface SapientAccessErr {
  userId: null;
  plan: null;
  isAdmin: false;
  error: NextResponse;
}
export type SapientAccess = SapientAccessOk | SapientAccessErr;

function deny(status: number, message: string, extra: object = {}): SapientAccessErr {
  return {
    userId: null,
    plan: null,
    isAdmin: false,
    error: NextResponse.json({ error: message, ...extra }, { status }),
  };
}

/**
 * Resolve the caller's Video-Feedback access. 404 when the flag is off (so the
 * feature is invisible), 401 unauthenticated, 403 when below the Max tier.
 */
export async function requireSapientAccess(): Promise<SapientAccess> {
  if (!SAPIENT_FEEDBACK_ENABLED) return deny(404, "Not found");

  const { userId, error } = await requireSession();
  if (error) return { userId: null, plan: null, isAdmin: false, error };

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true },
  });
  if (!user) return deny(404, "User not found");

  const plan = effectivePlan(user as EffectivePlanUser);
  const isAdmin = user.adminRole === "ADMIN";

  // MAX and above — only tiers below Max are denied. (ULTRA was listed here as
  // "above MAX" until spec Q17 deleted it; such a row now resolves to MAX and is
  // admitted by the MAX entry, which is the correct reason.)
  if (!isAdmin && !isMaxTierPlan(plan)) {
    return deny(403, "Video Feedback is a Max-plan feature.", { upgrade: true });
  }
  return { userId, plan, isAdmin, error: null };
}

/** Count a user's scans this UTC month (FAILED scans don't count toward the cap). */
export async function monthlyScanCount(userId: string): Promise<number> {
  const start = new Date();
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  return prisma.sapientScan.count({
    where: { userId, createdAt: { gte: start }, status: { not: "FAILED" } },
  });
}
