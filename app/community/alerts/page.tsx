/**
 * /community/alerts — creator trend alerts for the COMMUNITY workspace.
 *
 * Thin server wrapper around the shared AlertsPageClient (variant
 * "community" → /api/community/alerts). MONEY-FREE: community alert rows are
 * computed on the all-content lens with no pay data, and this surface renders
 * none. Auth is layered: the community layout guards the route group
 * client-side and every API call runs `requireCommunityLeader()` server-side.
 */
import { AlertsPageClient } from "@/components/alerts/AlertsPageClient";

export const metadata = { title: "Alerts" };

export default function CommunityAlertsPage() {
  return <AlertsPageClient variant="community" />;
}
