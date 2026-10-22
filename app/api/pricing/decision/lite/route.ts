/**
 * POST /api/pricing/decision/lite
 *
 * ⛔ LITE IS OFF SALE (owner, 2026-10-21: "Old plans exactly" — Pro and Max
 * only). This route used to start a LITE Checkout for a user with no live
 * subscription, so an old client or a direct call could still buy it. It now
 * refuses every request with the one shared 400, before any Stripe call.
 *
 * Existing LITE subscribers keep LITE by not changing plan; nothing here
 * touches them. Kept as a route (not deleted) so an old /pricing/decide bundle
 * gets a readable error instead of a 404.
 */
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { liteOffSaleRefusal } from "@/lib/stripe/live-plan-change";

export async function POST() {
  const { error } = await requireSession();
  if (error) return error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  return liteOffSaleRefusal();
}
