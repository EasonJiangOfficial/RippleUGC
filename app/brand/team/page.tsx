"use client";

/**
 * Brand team page — the UNIFIED staff surface.
 *
 * This page used to carry a 396-line inline copy of CommunityLeadersCard
 * (same state machine, same endpoints, same markup, different copy). Redesign
 * plan unit 4.3 collapsed it: the card is now one component parameterised by
 * org kind, and everything brand-specific — the `/api/brand/team` endpoints,
 * the `?orgKind=brand` preview-role start, and the brand ORG ACCOUNT counting
 * as OWNER off its session role — lives inside it.
 *
 * EditorManager / VaManager fold in the editor↔student and VA↔creator
 * ASSIGNMENT management that used to live on /brand/team/editors and
 * /brand/team/va (now redirects). Those APIs are org-scoped server-side.
 */
import { PageHeader } from "@/components/ui/PageHeader";
import { CommunityLeadersCard } from "@/components/community/CommunityLeadersCard";
import { EditorManager } from "@/components/editor/EditorManager";
import { VaManager } from "@/components/va/VaManager";

export default function BrandTeamPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title={
          <>
            Your <span className="text-[var(--color-primary)]">team</span>
          </>
        }
        description="Manage who has access to your brand account."
      />

      <CommunityLeadersCard org="brand" />

      <div className="border-t border-[var(--hairline)] pt-6">
        <EditorManager inviteEndpoint="/api/brand/team" hideInvite />
      </div>
      <div className="border-t border-[var(--hairline)] pt-6">
        <VaManager inviteEndpoint="/api/brand/team" hideInvite />
      </div>
    </div>
  );
}
