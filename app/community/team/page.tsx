"use client";

/**
 * Community team page — the UNIFIED leadership-team surface.
 *
 * - CommunityLeadersCard: invite staff (Manager / Editor / VA via the role
 *   selector), manage roles, and the shareable invite-link panel.
 * - EditorManager / VaManager: fold in the editor↔student and VA↔creator
 *   ASSIGNMENT management that previously lived on the separate
 *   /community/team/editors and /community/team/va pages (now redirects). The
 *   assignment APIs (/api/brand/team/editor-assignments,
 *   /api/brand/team/va-assignments) are org-scoped server-side and serve both
 *   org kinds.
 *
 * CREATOR invites live on the community **Creators** tab
 * (components/community/CommunityInviteCard), not here.
 *
 * See docs/plans/community-routing.md (LANE team).
 */
import { PageHeader } from "@/components/ui/PageHeader";
import { CommunityLeadersCard } from "@/components/community/CommunityLeadersCard";
import { EditorManager } from "@/components/editor/EditorManager";
import { VaManager } from "@/components/va/VaManager";

export default function CommunityTeamPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title={
          <>
            Community <span className="text-[var(--color-primary)]">team</span>
          </>
        }
        description="Manage the leadership team that runs your community, and assign editors and VAs to your creators. To invite creators, head to the Creators tab."
      />

      <CommunityLeadersCard />

      <div className="border-t border-[var(--hairline)] pt-6">
        <EditorManager inviteEndpoint="/api/community/team" hideInvite />
      </div>
      <div className="border-t border-[var(--hairline)] pt-6">
        <VaManager inviteEndpoint="/api/community/team" hideInvite />
      </div>
    </div>
  );
}
