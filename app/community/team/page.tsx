"use client";

/**
 * Community team page — the LEADERSHIP team only (CommunityLeadersCard): the
 * staff who run the community (BrandTeamMember rows on the community org).
 * Inviting an email with no account auto-provisions a COACHING account with
 * emailed credentials — mirrors the brand staff flow (`/api/brand/team`).
 *
 * CREATOR invites (invite code / link / email + the sent-invites list) live on
 * the community **Creators** tab now (components/community/CommunityInviteCard),
 * so inviting creators sits with the creators roster instead of here.
 *
 * See docs/plans/community-routing.md (LANE team).
 */
import { CommunityLeadersCard } from "@/components/community/CommunityLeadersCard";

export default function CommunityTeamPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Community{" "}
          <span className="font-display italic text-blue-600 dark:text-blue-400">
            team
          </span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Manage the leadership team that runs your community. To invite
          creators, head to the Creators tab.
        </p>
      </div>

      <CommunityLeadersCard />
    </div>
  );
}
