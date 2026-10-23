/**
 * ═══ THE ONE INSPIRATION-LIBRARY GATE (owner, 2026-09-30) ══════════════════
 * Verbatim: *"allow students in UGM to have access to inspriatoin library even
 * if theyre on lite"*.
 *
 * The library stays PRO / MAX / ADMIN / trial ({@link isInspirationPlan}), with
 * ONE carve-in: a LITE creator who is a member of User Generated Motion, the
 * owner's coaching community. Membership is a `BrandMembership` row on the UGM
 * org, the same marker the Creator Catalyst wind-down reads
 * (`hasCatalystMembership`, lib/credits/effective-plan.ts).
 *
 * EVERY inspiration gate routes through {@link hasInspirationAccess}: the API
 * guard (`requireInspirationUser`), video playback/insights
 * (`requireReferenceVideoViewer`), and the `inspirationAvailable` boolean on
 * `GET /api/user/plan` and `GET /api/user/profile` that the page, the sidebar
 * lock and the agent panel mirror. One rule, so a Lite UGM student is never
 * shown an upgrade wall while the API serves them, or the reverse.
 *
 * ⛳ LITE ONLY. FREE (the lapsed state) stays refused even for a UGM member,
 * and the research agent (MAX) is untouched.
 */
import { prisma } from "@/lib/prisma";
import { isInspirationPlan, type Plan } from "@/lib/plan-entitlement";
import type { PrismaTx } from "@/lib/credits/tx";

/** User Generated Motion — the COMMUNITY org row on production (read 2026-09-30). */
export const UGM_COMMUNITY_BRAND_ID = "cmqed5js40000jw04xaeaglus";

type MembershipClient = Pick<PrismaTx, "brandMembership">;

/** Indexed `take: 1` existence check. Fails CLOSED: a DB blip refuses. */
export async function hasUgmMembership(
  userId: string,
  client: MembershipClient = prisma,
): Promise<boolean> {
  try {
    const count = await client.brandMembership.count({
      where: { creatorId: userId, brandId: UGM_COMMUNITY_BRAND_ID },
      take: 1,
    });
    return count > 0;
  } catch (err) {
    console.error("[hasUgmMembership] membership read failed", err);
    return false;
  }
}

/**
 * May this account open the inspiration library? `plan` is the caller's
 * already-resolved effective plan. Only a LITE account pays the membership read.
 */
export async function hasInspirationAccess(
  userId: string,
  plan: Plan,
  client: MembershipClient = prisma,
): Promise<boolean> {
  if (isInspirationPlan(plan)) return true;
  if (plan !== "LITE") return false;
  return hasUgmMembership(userId, client);
}
