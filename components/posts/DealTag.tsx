"use client";

/**
 * DealTag — the compact, inline way to name a UGC deal on a planner card or
 * row: the deal's logo tile (or its initial in the deal's own colour) plus its
 * name. Owner, 2026-11-14: *"the different blocks or rows for the deals should
 * show up with different information and different tags like the campaign,
 * the status. The campaign should include the icon of the UGC deal"*.
 *
 * ONE implementation for the planner's list rows, board cards and calendar
 * cards, so a deal looks the same in all three views. The logo tile follows
 * `DealOptionRow` (components/posts/composer/DealOptionRow.tsx): the deal hue is
 * painted only through `dealEdgeStyle`, never `campaign.color` raw.
 *
 * PRESENTATIONAL. No fetch, no state.
 */
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { dealEdgeStyle, NO_DEAL_LABEL } from "@/components/posts/composer/DealOptionRow";

export interface DealTagCampaign {
  readonly id: string;
  readonly name: string;
  readonly color?: string | null;
  readonly logoUrl?: string | null;
}

export function DealTag({
  campaign,
  size = "sm",
  hideName = false,
  tone = "default",
  className = "",
}: {
  /** `null` = a post with no deal; renders a hollow tile and "No UGC deal". */
  readonly campaign: DealTagCampaign | null;
  /** sm = 16px tile, 11px text (cards). md = 20px tile, 12px text (rows). */
  readonly size?: "sm" | "md";
  /** Tile only (dense calendar cells). The name stays in `title` and aria. */
  readonly hideName?: boolean;
  /**
   * `muted` = a quieter, normal-weight name for a SECONDARY line (the List
   * row, where the row title must lead). The tile is unchanged. Board and
   * calendar cards keep `default`.
   */
  readonly tone?: "default" | "muted";
  readonly className?: string;
}) {
  const name = campaign?.name ?? NO_DEAL_LABEL;
  const initial = campaign?.name.trim().charAt(0) || "?";
  const tile = size === "md" ? "h-5 w-5 text-[10px]" : "h-4 w-4 text-[9px]";
  const text = size === "md" ? "text-xs" : "text-[11px]";

  return (
    <span
      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 ${className}`}
      style={dealEdgeStyle(campaign?.color)}
      title={name}
      data-testid={campaign ? `deal-tag-${campaign.id}` : "deal-tag-none"}
    >
      <span
        aria-hidden
        className={`flex ${tile} shrink-0 items-center justify-center overflow-hidden rounded ${
          campaign ? "bg-[var(--surface-hover)]" : "border border-dashed border-themed"
        }`}
      >
        {campaign && (
          <ImageWithFallback
            src={campaign.logoUrl}
            alt=""
            className="h-full w-full object-cover"
            fallback={
              <span className="font-semibold uppercase leading-none text-[var(--campaign-edge)] dark:text-[var(--campaign-edge-dark)]">
                {initial}
              </span>
            }
          />
        )}
      </span>
      {hideName ? (
        <span className="sr-only">{name}</span>
      ) : (
        <span
          className={`truncate ${text} ${
            !campaign
              ? "font-medium text-themed-muted"
              : tone === "muted"
                ? "font-normal text-themed-muted"
                : "font-medium text-themed"
          }`}
        >
          {name}
        </span>
      )}
    </span>
  );
}
