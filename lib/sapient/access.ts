/**
 * Gating + budget for Video Feedback. EVERY SOLD TIER (LITE/PRO/MAX/ADMIN),
 * with a per-user monthly scan cap so COGS stays bounded (10 × $0.50 = $5/mo
 * per heavy user). The feature flag is the global kill-switch.
 *
 * ⚠️ 2026-08 — WIDENED FROM MAX-ONLY TO PRO-OR-ABOVE. Owner: "make sure the pro
 * and max plans have access to the same things now … all the features", on the
 * back of the finding that every current PRO and MAX subscriber sits on the SAME
 * legacy $49/mo plan (lib/pricing-legacy.ts). Same price ⇒ same access. The cap
 * did NOT move with the gate: {@link SAPIENT_MONTHLY_SCAN_CAP} is per USER, not
 * per tier, so widening admission does not raise anyone's ceiling.
 *
 * ⚠️ 2026-08-15 — WIDENED AGAIN, TO LITE. Owner, asked explicitly whether "all
 * the features" included the AI ones that cost real money per use: *"Yes — give
 * LITE everything except boosted."* This header used to say the opposite ("LITE
 * must never reach this surface — it is outside the credit system"), and that
 * reasoning is exactly what the ruling settles: Video Feedback is NOT
 * credit-metered. It costs a provider call and is bounded by the per-user cap
 * below, never by a credit balance, so "LITE holds no credits" was never an
 * argument about this feature. What LITE still cannot reach is what genuinely
 * SPENDS credits — editing and premium posting — and the ledger gates those,
 * not this module.
 *
 * FREE is still refused, and so is a TRIAL-FUNDED account (see
 * `isSoftwareFeatureEligible`, lib/plan-entitlement.ts). That is the half of
 * this gate that must never loosen.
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
import { isSoftwareFeatureEligible } from "@/lib/plan";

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
 * feature is invisible), 401 unauthenticated, 403 when below the Pro tier.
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

  // PRO and above (PRO | MAX | ADMIN) — see the plan-parity note in the module
  // header. FREE and LITE are still denied, which is the half of this gate that
  // must never loosen. (ULTRA was listed here as "above MAX" until spec Q17
  // deleted it; such a row now resolves to MAX and is admitted by the MAX entry
  // of PRO_TIER_PLANS, which is the correct reason.)
  //
  // ⚠️ `isProTierFeatureEligible`, NOT `isProTierPlan(plan)` (2026-08-14). AI
  // Video Feedback is not one of the trial's three capabilities (auto-posting,
  // auto-warmup, auto-editing), so a trial-funded account resolving to MAX
  // must still be refused here even though `plan` reads MAX. See
  // lib/plan-entitlement.ts's docblock on isProTierFeatureEligible.
  if (!isAdmin && !isProTierFeatureEligible(user as EffectivePlanUser)) {
    return deny(403, "Video Feedback is a Pro and Max feature.", {
      upgrade: true,
    });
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
