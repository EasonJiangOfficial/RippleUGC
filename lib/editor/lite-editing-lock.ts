/**
 * Editing lock — present in the nav, greyed, not clickable.
 *
 * ⛳ PLAN TIER, AND ONLY PLAN TIER. Owner, 2026-08-27: *"the auto editing isnt
 * restricted to boosted campaigns … its restricted to plan tier"*. Editing is
 * `isExternalHandoffPlan` (Pro / Max) and nothing else.
 *
 * ⛔ THE OLD RULE, AND WHY IT IS GONE. Owner, 2026-08-17: "a Boosted deal
 * includes editing … Lite cannot pick Boosted, so Lite stays gated." That
 * carried a second arm: a live `fulfilment === BOOSTED` campaign also unlocked
 * editing, whatever the plan.
 *
 * Its premise died on 2026-08-27, when joined UGC Deals became boostable and
 * `allowBoosted` was deleted from the wizard. "Lite cannot pick Boosted" is no
 * longer true, so the arm that assumed it had become a way for a Lite creator
 * to buy a 30-credit boost and get a Pro-tier feature with it. The owner's
 * correction closes that, and the boosted card no longer advertises editing.
 *
 * ⚠️ THIS IS NOT `proOnly`. `proOnly` HIDES the item and also excludes a
 * trial-funded account. Auto-editing is one of the trial's promised
 * capabilities (trial resolves to MAX, which is a handoff plan).
 *
 * A leaf: no Prisma, no `next/*`. The sidebar (client) and the page guard
 * (server) both read these so the tooltip and the predicate cannot drift.
 */
import type { Plan as PrismaPlan } from "@prisma/client";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";

/** Native `title` / aria copy. Matches the Boosted-card upgrade tone. */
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
 * Locked when the creator's PLAN does not include editing.
 *
 * ADMIN stays open (they run the marketplace). Unknown / missing plan stays
 * unlocked so the nav does not flash a false lock before plan loads.
 *
 * ⚠️ `hasActiveBoostedCampaign` IS ACCEPTED AND DELIBERATELY IGNORED. Owning a
 * boosted deal no longer unlocks editing (see the module docblock). The
 * parameter is kept so the ~6 call sites and the sidebar's client/server pair
 * stay one signature while the rule settles; it must never become an arm of
 * this predicate again without a newer owner instruction than 2026-08-27.
 */
export function isLiteEditingLocked(
  plan: string | null | undefined,
  _hasActiveBoostedCampaign = false,
): boolean {
  if (!plan) return false;
  if (plan === "ADMIN") return false;
  return !isExternalHandoffPlan(plan as PrismaPlan);
}

export function applyLiteEditingLock<
  T extends { href: string; locked?: boolean; lockReason?: string },
>(
  item: T,
  plan: string | null | undefined,
  planLoaded: boolean,
  hasActiveBoostedCampaign = false,
): T {
  if (!planLoaded) return item;
  if (item.href !== LITE_EDITING_NAV_HREF) return item;
  if (!isLiteEditingLocked(plan, hasActiveBoostedCampaign)) return item;
  return { ...item, locked: true, lockReason: LITE_EDITING_UPGRADE_TOOLTIP };
}
