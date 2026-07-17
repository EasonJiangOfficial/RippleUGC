"use client";

/**
 * Community LEADER Opportunities page (/community/opportunities). Thin wrapper —
 * all logic lives in CommunityOpportunitiesBoard so it self-fetches and handles
 * the feature-off (404) empty state. The sidebar nav entry is wired separately.
 */
import { CommunityOpportunitiesBoard } from "@/components/community/CommunityOpportunitiesBoard";

export default function CommunityOpportunitiesPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <CommunityOpportunitiesBoard />
    </div>
  );
}
