"use client";

/**
 * Brand team page — the UNIFIED leadership-team surface.
 *
 * - OrgTeamCard (components/org/OrgTeamCard, orgKind="brand"): invite staff
 *   (Manager / Editor / Head editor / VA), manage roles, remove seats, and the
 *   shareable invite-link panel. The SAME component the community team page
 *   renders — this page used to carry a 434-line inline fork of it.
 * - EditorManager / VaManager: the editor↔student and VA↔creator ASSIGNMENT
 *   management folded in from the former /brand/team/editors and /brand/team/va
 *   pages (now redirects). The assignment APIs are org-scoped server-side.
 *
 * CREATOR invites live on the brand **Creators** tab, not here.
 */
import { OrgTeamCard } from "@/components/org/OrgTeamCard";
import { EditorManager } from "@/components/editor/EditorManager";
import { VaManager } from "@/components/va/VaManager";

export default function BrandTeamPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Your{" "}
          <span className="font-display italic text-blue-600 dark:text-blue-400">
            team
          </span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Manage who has access to your brand account, and assign editors and
          VAs to your creators. To invite creators, head to the Creators tab.
        </p>
      </div>

      <OrgTeamCard orgKind="brand" />

      <div className="border-t border-themed pt-6">
        <EditorManager inviteEndpoint="/api/brand/team" hideInvite />
      </div>
      <div className="border-t border-themed pt-6">
        <VaManager inviteEndpoint="/api/brand/team" hideInvite />
      </div>
    </div>
  );
}
