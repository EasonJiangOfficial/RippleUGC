"use client";

/**
 * Community leader — VA management page. Invite VA staff + assign community
 * creators. Renders inside the /community layout guard; the assignment API
 * (shared /api/brand/team/va-assignments) enforces owner-only + org scoping
 * server-side (requireBrandOwner resolves the community org).
 */
import { VaManager } from "@/components/va/VaManager";

export default function CommunityVaPage() {
  return <VaManager inviteEndpoint="/api/community/team" />;
}
