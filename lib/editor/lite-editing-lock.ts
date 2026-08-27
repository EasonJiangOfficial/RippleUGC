/**
 * Editing lock — present in the nav, greyed, not clickable.
 *
 * Owner, 2026-08-17: a Boosted deal includes editing. A normal (API-only)
 * deal gates it. Lite cannot pick Boosted, so Lite stays gated. Pro / Max
 * already have Boosted on the plan (`isExternalHandoffPlan` — the same
 * predicate that enables the Boosted radio), so they unlock at the plan
 * layer. A live `fulfilment === BOOSTED` campaign is the other half, for
 * anyone who already has one.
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
 * Locked when the creator cannot reach Boosted and has no live boosted deal.
 * ADMIN stays open (they run the marketplace). Unknown / missing plan stays
 * unlocked so the nav does not flash a false lock before plan loads.
 */
export function isLiteEditingLocked(
  plan: string | null | undefined,
  hasActiveBoostedCampaign = false,
): boolean {
  if (hasActiveBoostedCampaign) return false;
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
