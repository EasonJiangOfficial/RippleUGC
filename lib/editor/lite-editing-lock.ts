/**
 * Editing lock — present in the nav, greyed, not clickable.
 *
 * ⛳ THE RULE (owner, 2026-10-21, verbatim): *"keep everythign about editors the
 * same only availbe on max and pro plan unless assigned an editor"*.
 *
 *   unlocked  = an assigned editor (EditorAssignment row), on ANY plan
 *             OR a plan in EDITING_UNLOCKED_PLANS (PRO / MAX / ADMIN)
 *   null plan = unlocked, so the nav does not flash a false lock before the
 *               plan loads.
 *
 * ⛔ IT NO LONGER READS lib/plan/publish-routing.ts. The old rule rode
 * `isExternalHandoffPlan`, which is the boosted-posting rail table. Boosted
 * posting ended on 2026-10-21, so editing access must not depend on it.
 *
 * ⚠️ THIS IS NOT `proOnly`. `proOnly` HIDES the item and also excludes a
 * trial-funded account. Editing is one of the trial's capabilities (the trial
 * resolves to MAX).
 *
 * A leaf: no Prisma, no `next/*`. The sidebar (client) and the page guard
 * (server) both read it, so the tooltip and the predicate cannot drift.
 */
import type { Plan as PrismaPlan } from "@prisma/client";

/**
 * Plans that include editing without an assignment. The SAME list as
 * `EDIT_REQUEST_ELIGIBLE_PLANS` (lib/editor/requests.ts, the Ripple editor
 * pool). It is restated here only because that module imports Prisma and this
 * leaf ships to the client; `lite-editing-lock.test.ts` fails if they drift.
 */
export const EDITING_UNLOCKED_PLANS: readonly PrismaPlan[] = Object.freeze([
  "PRO",
  "MAX",
  "ADMIN",
]);

/** Native `title` / aria copy. */
export const LITE_EDITING_UPGRADE_TOOLTIP = "Upgrade to Pro or Max";

/**
 * The real Editing destination.
 *
 * ⚠️ WAS `/auto-edit` UNTIL 2026-08-27. Owner: *"the editing page on v2 should
 * be fully replaced by the one on production"* — V2's auto-editing deliveries
 * library is deleted and `/auto-edit` is now a redirect to `/editing`. This
 * constant must name the href the SIDEBAR ROW carries, because
 * `applyLiteEditingLock` matches on it; leaving it on the old path would grey
 * a row that no longer exists and silently unlock the one that does.
 */
export const LITE_EDITING_NAV_HREF = "/editing";

/**
 * Locked when the creator has no assigned editor AND their plan does not
 * include editing. See the module docblock for the rule.
 */
export function isLiteEditingLocked(
  plan: string | null | undefined,
  hasAssignedEditor = false,
): boolean {
  if (hasAssignedEditor) return false;
  if (!plan) return false;
  return !(EDITING_UNLOCKED_PLANS as readonly string[]).includes(plan);
}

export function applyLiteEditingLock<
  T extends { href: string; locked?: boolean; lockReason?: string },
>(
  item: T,
  plan: string | null | undefined,
  planLoaded: boolean,
  hasAssignedEditor = false,
): T {
  if (!planLoaded) return item;
  if (item.href !== LITE_EDITING_NAV_HREF) return item;
  if (!isLiteEditingLocked(plan, hasAssignedEditor)) return item;
  return { ...item, locked: true, lockReason: LITE_EDITING_UPGRADE_TOOLTIP };
}
