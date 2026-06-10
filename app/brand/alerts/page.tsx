/**
 * /brand/alerts — creator trend alerts for the BRAND workspace.
 *
 * Thin server wrapper around the shared AlertsPageClient (variant "brand" →
 * /api/brand/alerts + /brand/creators/[id] links). Auth is layered: the brand
 * layout guards the route group client-side and every API call re-verifies
 * the brand session server-side.
 */
import { AlertsPageClient } from "@/components/alerts/AlertsPageClient";

export const metadata = { title: "Alerts" };

export default function BrandAlertsPage() {
  return <AlertsPageClient variant="brand" />;
}
