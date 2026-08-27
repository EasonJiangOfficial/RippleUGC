"use client";

/**
 * CampaignCard — one campaign tile (Ripple V2.1 · Signal · Grid · Klein).
 *
 * EXTRACTED from `CampaignsPageContent` (plan unit 3.4): it was defined inline
 * in the page body while `components/campaigns/` already held nine extracted
 * pieces. The `Campaign` type travels WITH the card rather than staying on the
 * page, so the dependency runs one way (page → card) and no barrel is needed.
 *
 * V2.1 restyle, behaviour untouched:
 *   • Flat card, hairline border, radius 0. Hover sharpens the border to
 *     `--border-strong` and takes the 2px Klein `inset` top edge — the spec's
 *     interactive-card treatment. No lift, no shadow, no ring.
 *   • The campaign's own colour is DATA, so it stays: it draws the card's top
 *     edge (a hard 3px rule bled to the frame) and the square swatch. Only its
 *     hardcoded `#2563eb` fallback moved onto `--color-primary`.
 *   • "Sponsored" is the spec's tag — 1px current-colour border, 2px radius,
 *     transparent fill, micro mono caps — not a filled pill.
 *   • Handles and counts are the mono data voice with tabular numerals.
 *   • The delete affordance is a square crimson plate on the page ground, not a
 *     shadowed red circle.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { CalendarClock, Instagram, X } from "lucide-react";
import { BoostedMark } from "@/components/posts/BoostedMark";
import { isPartnerRailCampaign } from "@/lib/plan/boosted-campaigns";
import {
  FacebookIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";

export interface ConnectedAccount {
  id: string;
  platform: string;
  username: string;
}

export interface Campaign {
  id: string;
  name: string;
  color: string | null;
  /**
   * The campaign's OWN logo (Campaign.logo, set in the admin editor), resolved
   * server-side by GET /api/campaigns to a renderable URL. Shown as a square
   * brand mark on the card in place of the colour swatch. Null / undefined →
   * the card falls back to the swatch.
   */
  logoUrl?: string | null;
  description: string | null;
  createdAt: string;
  brandId: string | null;
  brand: {
    id: string;
    brandName: string | null;
    brandLogo: string | null;
    brandColors: { primary?: string; secondary?: string } | null;
    // Org sub-type. When "COMMUNITY", clicking the card opens the member-facing
    // community view instead of the campaign detail. Optional because the
    // /api/campaigns payload only carries it once that route includes it; until
    // then the field is undefined and click-through behaves normally.
    orgType?: "BRAND" | "COMMUNITY" | null;
  } | null;
  isSponsored?: boolean;
  /**
   * How this campaign is fulfilled. "BOOSTED" = the partner warms the accounts
   * up and posts by hand — $25/month of real cost to Ripple, and 30 credits a
   * month to the creator beyond the 1 Pro includes / 3 Max includes
   * (lib/plan/boosted-campaigns.ts).
   *
   * ⚠️ OPTIONAL, AND IT MUST STAY OPTIONAL. `Campaign.fulfilment` is a WRITTEN,
   * UNAPPLIED migration, so on a database where it is not deployed the list
   * payload carries no such key — the card then shows no tag, which is exactly
   * right, rather than crashing or claiming "Normal".
   */
  fulfilment?: "NORMAL" | "BOOSTED" | null;
  /**
   * Picked as Boosted, awaiting the partner call: `fulfilment` is still NORMAL
   * and nothing has been charged. Read through `isPartnerRailCampaign`, never
   * compared here — owner, 2026-08-27: *"this is a boosted campaign yet it says
   * normal posting"*. `/api/campaigns` uses `include:`, so this scalar is on
   * the wire already; optional for the same reason `fulfilment` is.
   */
  boostRequestedAt?: string | null;
  connectedAccounts: ConnectedAccount[];
  _count: {
    scheduledPosts: number;
  };
}

/** Per-platform glyph. Exhaustive — the old IG-else-TikTok ternary rendered
 *  YouTube/Facebook accounts with a TikTok icon, which read as "connected the
 *  wrong platform". */
function PlatformGlyph({ platform }: { platform: string }) {
  const key = platform.toUpperCase();
  if (key === "INSTAGRAM")
    return <Instagram className="h-3 w-3 text-[var(--color-instagram)]" />;
  if (key === "YOUTUBE")
    return <YouTubeIcon className="h-3 w-3 text-[var(--chart-youtube)]" />;
  if (key === "FACEBOOK")
    return <FacebookIcon className="h-3 w-3 text-[var(--chart-facebook)]" />;
  return <TikTokIcon className="h-3 w-3 text-tiktok" />;
}

export function CampaignCard({
  campaign,
  onDeleteRequest,
}: {
  campaign: Campaign;
  onDeleteRequest: (campaign: Campaign) => void;
}) {
  const router = useRouter();
  const [hovered, setHovered] = useState(false);

  // Community campaigns (brand org is COMMUNITY) open the member-facing
  // community view; everything else opens the normal campaign detail.
  const isCommunity = campaign.brand?.orgType === "COMMUNITY";
  // The member-facing community view is keyed on the community ORG id (the
  // owning brand's id), not the campaign id.
  const destination = isCommunity
    ? `/community-view/${campaign.brandId ?? campaign.brand?.id ?? ""}`
    : `/campaigns/${campaign.id}`;
  const openCampaign = () => {
    if (campaign.isSponsored) {
      void fetch(`/api/campaigns/${campaign.id}/click`, { method: "POST" }).catch(() => {});
    }
    router.push(destination);
  };

  const edge = campaign.color ?? "var(--color-primary)";

  return (
    <div
      className="relative z-0 h-full"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <AnimatePresence>
        {hovered && !campaign.brandId && (
          <motion.button
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.7 }}
            transition={{ duration: 0.12 }}
            onClick={(e) => { e.stopPropagation(); onDeleteRequest(campaign); }}
            aria-label="Delete UGC Deal"
            className="absolute -right-2 -top-2 z-50 flex h-7 w-7 items-center justify-center border border-[var(--background)] bg-[var(--danger-fill)] text-[var(--danger-fill-label)] transition-colors duration-state ease-state hover:brightness-110"
          >
            <X className="h-3.5 w-3.5" />
          </motion.button>
        )}
      </AnimatePresence>

      <div
        className="flex h-full min-h-[220px] cursor-pointer flex-col border border-[var(--hairline)] bg-[var(--surface)] p-5 transition-[border-color,box-shadow] duration-state ease-state hover:border-[var(--border-strong)] hover:shadow-[inset_0_2px_0_var(--color-primary)]"
        style={
          campaign.brand?.brandColors?.primary
            ? {
                borderColor: campaign.brand.brandColors.primary,
                borderWidth: 2,
              }
            : undefined
        }
        tabIndex={0}
        role="button"
        onKeyDown={(e: React.KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openCampaign();
          }
        }}
        onClick={openCampaign}
      >
        {/* The campaign's colour as the card's top edge — bled to the frame,
            hard-edged. Structure, not a floating pill. */}
        <div
          className="-mx-5 -mt-5 mb-5 h-[3px]"
          style={{ backgroundColor: edge }}
        />

        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-heading-3 text-themed">{campaign.name}</h3>
              {campaign.isSponsored && (
                <span className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-[var(--link)]">
                  Sponsored
                </span>
              )}
              {/* Which campaigns are boosted, answerable at a glance — the
                  creator is paying 30 credits a month for each one beyond
                  their inclusion, and until this tag the only way to find out
                  was to open every campaign in turn.
                  ⛳ COLLAPSED ONTO THE SHARED MARK (2026-08-15). This used to
                  be a hand-rolled tag in the SUCCESS hue with no glyph, which
                  meant the same fact wore a GREEN badge here and a KLEIN one
                  with a rocket on the planner row and in the composer — two
                  visual languages for one concept, which is how
                  "differentiated" quietly stops being true. There is one mark
                  now: components/posts/BoostedMark.tsx. Do not re-fork it.
                  ⛳ AND THROUGH `isPartnerRailCampaign`, NEVER `fulfilment`
                  RAW (owner, 2026-08-27: *"this is a boosted campaign yet it
                  says normal posting"*). A deal picked as Boosted is PENDING
                  until the partner call is marked — `boostRequestedAt` set,
                  `fulfilment` still NORMAL — and it is on the partner rail
                  from the moment it is picked. Purely presentational: nothing
                  here is billed or counted. */}
              {isPartnerRailCampaign(campaign) && (
                <BoostedMark className="shrink-0" />
              )}
            </div>
            {campaign.description && (
              <p className="mt-1.5 line-clamp-2 text-body-sm text-themed-muted">
                {campaign.description}
              </p>
            )}
          </div>
          {/* Logo block (falls back to the colour swatch). The campaign's own
              logo is the admin-set brand mark; when absent we keep the swatch
              so the card is never mark-less. */}
          {campaign.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={campaign.logoUrl}
              alt={`${campaign.name} logo`}
              className="h-10 w-10 shrink-0 border border-[var(--hairline)] object-contain"
              onError={(e) => {
                // Signed URL expired / storage hiccup — hide the broken image
                // gracefully rather than showing a torn-image glyph.
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          ) : (
            <span
              aria-hidden="true"
              className="mt-1.5 h-3 w-3 shrink-0"
              style={{ backgroundColor: edge }}
            />
          )}
        </div>

        <div className="flex-1 space-y-3">
          <div className="flex items-center gap-2 text-body-sm text-themed-muted">
            <CalendarClock className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden="true" />
            <span>
              <span className="font-mono tabular-nums">
                {campaign._count?.scheduledPosts ?? 0}
              </span>{" "}
              scheduled posts
            </span>
          </div>

          {(campaign.connectedAccounts?.length ?? 0) > 0 ? (
            <div className="flex flex-wrap gap-2">
              {campaign.connectedAccounts!.map((account) => (
                <div
                  key={account.id}
                  className="flex items-center gap-1.5 rounded-sm border border-[var(--hairline)] px-2 py-0.5 font-mono text-mono-data text-themed-muted"
                >
                  <PlatformGlyph platform={account.platform} />
                  @{account.username}
                </div>
              ))}
            </div>
          ) : (
            <p className="font-mono text-micro uppercase text-themed-dim">
              No accounts linked
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
