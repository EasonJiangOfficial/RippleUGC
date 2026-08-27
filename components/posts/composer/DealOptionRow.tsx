"use client";

/**
 * DealOptionRow — ONE way to draw a UGC Deal as a choosable thing.
 *
 * Owner, 2026-08-27, verbatim: *"I like the single plan flow step of choosign
 * the campagin I like the component you have for that I dont like the batch
 * plan step where you select the deal from a dropdown, the dropdown needs to
 * be custom with the deal name, logo, and boosted status with the deal color
 * aswell, match it to similar to the single video plan flow"*.
 *
 * The single flow's `CampaignStep` already drew exactly that — brand logo,
 * deal name, live-account count, the boosted mark, and a 3px bled edge in the
 * deal's own colour. The batch flow's `VideosStep` drew a bare native
 * `<select>` whose options were plain text ("No UGC deal", "Autumn drop"), so
 * the same decision looked like two unrelated products depending on which
 * button you pressed on the first screen.
 *
 * ⛳ EXTRACTED, NOT COPIED. This file is the ONLY implementation; both flows
 * mount it. A second copy is how the two would drift again, and they have
 * already drifted once — a shared row is also what makes the boosted rule
 * below a single place to be right.
 *
 * ═══ ⛳ BOOSTED IS `isPartnerRailCampaign`, NEVER `fulfilment === "BOOSTED"` ══
 * A deal the creator picked as Boosted is PENDING until the partner call is
 * marked: `boostRequestedAt` is set and `fulfilment` is still NORMAL. It is on
 * the partner rail from the moment it is picked and must wear the mark from
 * then. Five surfaces got this wrong and were fixed in `725768c43`; the
 * predicate lives in `lib/plan/boosted-campaigns.ts` and is read, never
 * re-spelled.
 *
 * ⚠️ AND THE FIELD HAS TO ACTUALLY ARRIVE. `isPartnerRailCampaign` reads
 * `boostRequestedAt`, so a caller that silently drops it makes the correct
 * predicate behave exactly like the old broken one, with no error anywhere.
 * That has already happened once in `PlannerSlideout`. Both call sites here
 * pass `ComposerCampaign`, which carries the field
 * (`NewVideoComposer.tsx`), and `app/posts/create/page.tsx` forwards it from
 * `/api/campaigns`.
 *
 * ⚠️ THIS ROW DECIDES WHAT IS *SAID*, NOT WHAT IS *CHARGED*. The premium rail
 * flag the submit path stamps still reads `fulfilment` raw, on purpose, and
 * that asymmetry is deliberate: a pending deal looks boosted and is billed
 * nothing. See `components/credits/ActionCostNote.tsx`.
 *
 * PRESENTATIONAL. No fetch, no state, no rules.
 */
import type { CSSProperties, ReactNode } from "react";

import { BoostedMark } from "@/components/posts/BoostedMark";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { campaignEdgeColors } from "@/lib/campaign-edge-color";
import { isPartnerRailCampaign } from "@/lib/plan/boosted-campaigns";

/**
 * The shape both flows already hold. Structural rather than the concrete
 * `ComposerCampaign` import so this file stays free of the composer, and
 * `connectedAccounts` is `unknown[]` because the only thing drawn from it is
 * a LENGTH — the liveness filter belongs to the caller, which is the one that
 * knows what "still postable" means on its own screen.
 */
export interface DealOptionCampaign {
  readonly id: string;
  readonly name: string;
  readonly color?: string | null;
  readonly logoUrl?: string | null;
  readonly fulfilment?: "NORMAL" | "BOOSTED" | null;
  readonly boostRequestedAt?: string | null;
}

/** The label for the real, selectable "no deal" answer. Never a blank. */
export const NO_DEAL_LABEL = "No UGC deal";

/**
 * The deal's colour, as the two clamped custom properties the row's bled edge
 * and its logo fallback both read. Exported so a caller that needs the same
 * edge on its own wrapper does not re-derive it.
 */
export function dealEdgeStyle(color: string | null | undefined): CSSProperties {
  const edge = campaignEdgeColors(color);
  return {
    "--campaign-edge": edge.light,
    "--campaign-edge-dark": edge.dark,
  } as CSSProperties;
}

export function DealOptionRow({
  campaign,
  accountCount,
  meta,
  compact = false,
  trailing,
}: {
  /** `null` renders the "No UGC deal" answer, which is a real choice. */
  readonly campaign: DealOptionCampaign | null;
  /** Live, postable accounts. Omitted (or `null`) drops the line entirely
   *  rather than printing a misleading "0 accounts". */
  readonly accountCount?: number | null;
  /** Extra second-line detail, appended after the account count. */
  readonly meta?: string | null;
  /** Dropdown density: a 20px tile and no second line, so a row fits a
   *  `SelectItem` without the list becoming a page of cards. */
  readonly compact?: boolean;
  readonly trailing?: ReactNode;
}) {
  // ⚠️ THROUGH THE HELPER, NEVER `campaign.color` RAW: an unclamped stored
  // colour can drop under 3:1 on one of the two grounds, and this is the only
  // place in the product allowed to paint a deal's own hue.
  const style = dealEdgeStyle(campaign?.color);
  const boosted = campaign ? isPartnerRailCampaign(campaign) : false;
  const initial = campaign?.name.trim().charAt(0) || "?";
  const tile = compact ? "h-5 w-5" : "h-7 w-7";

  const secondLine =
    accountCount == null
      ? (meta ?? null)
      : `${accountCount === 1 ? "1 account" : `${accountCount} accounts`}${
          meta ? ` · ${meta}` : ""
        }`;

  return (
    <span
      className="flex min-w-0 flex-1 items-center gap-2.5"
      style={style}
      data-testid={
        campaign ? `deal-option-${campaign.id}` : "deal-option-none"
      }
    >
      {/* NO LOGO IS A REAL STATE, not a failure: the tile keeps the deal's own
          colour and shows its initial, so it reads as this deal rather than as
          a broken image. `ImageWithFallback` also covers the dead-URL case,
          where a raw <img> paints its alt text and ignores border-radius.
          The "no deal" answer gets a hollow tile in the neutral surface, which
          is what makes it read as an answer rather than as a missing one. */}
      <span
        className={`flex ${tile} shrink-0 items-center justify-center overflow-hidden rounded-md ${
          campaign
            ? "bg-[var(--surface-hover)]"
            : "border border-dashed border-themed"
        }`}
      >
        {campaign && (
          <ImageWithFallback
            src={campaign.logoUrl}
            alt=""
            className="h-full w-full object-cover"
            fallback={
              <span className="text-[11px] font-semibold uppercase text-[var(--campaign-edge)] dark:text-[var(--campaign-edge-dark)]">
                {initial}
              </span>
            }
          />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={`truncate text-sm font-medium ${
              campaign ? "text-themed" : "text-themed-muted"
            }`}
          >
            {campaign?.name ?? NO_DEAL_LABEL}
          </span>
          {boosted && <BoostedMark className="shrink-0" />}
        </span>
        {!compact && secondLine && (
          <span className="block truncate text-xs text-themed-dim">
            {secondLine}
          </span>
        )}
      </span>
      {/* ⛳ THE ACCOUNT COUNT SURVIVES THE COMPACT ROW, it just moves. A
          dropdown row that grows a second line becomes a page of cards at four
          deals, but the count is the one fact that says what picking this deal
          will DO — it is the set of accounts the video may reach — so it goes
          to the trailing edge instead of being dropped. Absent count, absent
          element: "0 accounts" on a deal we simply were not told about is
          worse than saying nothing. */}
      {compact && accountCount != null && (
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-themed-dim">
          {accountCount}
        </span>
      )}
      {trailing}
    </span>
  );
}

/**
 * The 3px bled edge in the deal's colour, for a container that already carries
 * {@link dealEdgeStyle}. Turned to the LEFT because these are rows rather than
 * cards — the same treatment the campaigns list uses on its cards, not a third
 * way of showing a deal's colour, and not the blue accent: colour here says
 * WHICH deal, which is the documented exemption to the one-accent rule.
 */
export function DealEdge() {
  return (
    <span
      aria-hidden
      className="absolute inset-y-0 left-0 w-[3px] bg-[var(--campaign-edge)] dark:bg-[var(--campaign-edge-dark)]"
    />
  );
}
