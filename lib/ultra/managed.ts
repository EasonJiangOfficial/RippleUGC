/**
 * The SINGLE source of truth for "is this an Ultra creator's VA-managed post?"
 *
 * PRODUCT MODEL (owner, standing truth): the Ultra tier is Ripple's own offer to
 * creators — it has nothing to do with brands. An Ultra creator only films
 * content; the VA and editors handle the rest, INCLUDING approving the creator's
 * posts. So every seam that used to ask "is this a brand-sponsored campaign?" now
 * asks "is this an ULTRA creator's post?" — VA approval, the dispatch choke
 * point, the VA-grid roster, and the create-time grid snap all key off the plan,
 * never the campaign's brand shape. (Normal brand-team editors/VAs stay
 * brand-assigned — a separate concept this predicate does NOT touch.)
 *
 * WHY A PLAN CHECK IS EXACT (and safe to express as a Prisma `where`):
 * `effectivePlan` (lib/plan.ts) returns `user.plan` UNCHANGED for ULTRA (ULTRA is
 * operator-granted, never trial-downgraded), and no non-ULTRA plan can ever
 * RESOLVE to ULTRA (a trial only ever yields MAX or FREE). Therefore the stored
 * DB field `plan === "ULTRA"` is exactly equivalent to `effectivePlan(user) ===
 * "ULTRA"`. That equivalence lets the roster query filter on `user: { plan:
 * ULTRA_MANAGED_PLAN }` (a DB join) rather than resolving each creator's
 * effective plan in JS.
 */
import { effectivePlan, type EffectivePlanUser } from "@/lib/plan";

/**
 * The single plan tier whose posts are VA-managed end-to-end (creator
 * hands-off). Exported so the roster Prisma filter references THIS constant
 * rather than re-typing the literal `"ULTRA"`.
 */
export const ULTRA_MANAGED_PLAN = "ULTRA" as const;

/** Plan-string form: does this EFFECTIVE plan put the creator under VA management? */
export function isUltraManagedPlan(plan: string | null | undefined): boolean {
  return plan === ULTRA_MANAGED_PLAN;
}

/**
 * User form: resolve the creator's effective plan, then apply the predicate.
 * A null/undefined user is never managed (fail-closed). This is what the
 * approval, dispatch, and grid-snap seams call — they all hold an
 * {@link EffectivePlanUser}.
 */
export function isUltraManagedCreator(
  user: EffectivePlanUser | null | undefined,
): boolean {
  if (!user) return false;
  return isUltraManagedPlan(effectivePlan(user));
}
