"use client";

/**
 * CampaignSection — one titled group of campaign cards ("Campaigns" /
 * "Partnered Brands" / "Archived").
 *
 * EXTRACTED from `CampaignsPageContent` (plan unit 3.4) alongside
 * `CampaignCard`. Rendered only when its bucket is non-empty (the caller hides
 * empty sections).
 *
 * V2.1 restyle:
 *   • The section title is heading-3 in full-strength ink over a hairline rule
 *     — structure carries the grouping, so the label no longer has to shout in
 *     muted grey.
 *   • The framer-motion mount stagger is GONE. "Motion is an event, never an
 *     ambience" (spec § Motion): a scale-in cascade on every card in a grid is
 *     exactly the ambient reveal the language retires, and it also meant the
 *     grid animated on every re-render of the page.
 */

import { CampaignCard, type Campaign } from "@/components/campaigns/CampaignCard";

export function CampaignSection({
  title,
  campaigns,
  onDeleteRequest,
  gridProps,
}: {
  title: string;
  campaigns: Campaign[];
  onDeleteRequest: (campaign: Campaign) => void;
  gridProps?: React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
}) {
  return (
    <section>
      <h2 className="mb-5 border-b border-[var(--hairline)] pb-3 text-heading-3 text-themed">
        {title}
      </h2>
      <div
        className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-2 lg:grid-cols-3"
        {...gridProps}
      >
        {campaigns.map((campaign) => (
          <CampaignCard
            key={campaign.id}
            campaign={campaign}
            onDeleteRequest={onDeleteRequest}
          />
        ))}
      </div>
    </section>
  );
}
