/**
 * /analytics → /dashboard.
 *
 * Owner 2026-08-24: *"rename dashboard to analytics"*. The creator's analytics
 * page IS /dashboard, and that path stays canonical — it owns three child
 * routes (inbox, portfolio, profile), the middleware auth prefix, every
 * bookmark, the post-login destination and the links in outgoing email. This
 * file only closes the other half of the "/analytics returns 404" report: the
 * nav now says Analytics, so typing /analytics must land somewhere.
 */
import { redirect } from "next/navigation";

export default function AnalyticsPage() {
  redirect("/dashboard");
}
