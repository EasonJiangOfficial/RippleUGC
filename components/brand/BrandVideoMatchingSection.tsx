"use client";

/**
 * Brand-side matching surfaces for one creator.
 *
 * This file is the home of TWO things:
 *
 *  1. `brandMatchPanelEndpoints` — the brand-scoped matching API family the
 *     shared ManualMatchPanel drives (also consumed by the payments roster,
 *     windowed to one pay cycle there).
 *  2. `BrandMatchingLibrary` — the creator-detail page's INLINE matching
 *     library: the full ManualMatchPanel (variant="inline") rendered directly
 *     inside the combined Videos card under a slim "Matching library"
 *     sub-heading. This replaced the old standalone "Video Matching" summary
 *     card + "Manage Matching" slideout (owner request: the Videos section IS
 *     the gallery; no separate slideout on the brand side).
 *
 * The library gives a brand the SAME cross-platform matching surface creators
 * have on their campaign page: review the creator's UnifiedVideo groups
 * (auto + manual), unmatch a single platform out of a group, fill a group's
 * missing platform, build new manual matches across the four platform
 * columns, set per-video custom pay (the click-to-edit pay pill), and Mark
 * Irrelevant / Undo. It reuses the shared ManualMatchPanel
 * (components/campaigns) verbatim — only the API endpoints differ, pointed at
 * the brand-scoped /api/brand/creators/[id]/matching family which enforces
 * brand authz server-side (brand membership + brand-campaign scope, with the
 * member's personal-account posts as display-only rows).
 *
 * Matching here is about CROSS-PLATFORM GROUPING (which posts are the same
 * video). It is deliberately separate from the ledger table's Match/Unmatch
 * toggle in the same card, which controls payout INCLUSION
 * (PlatformPost.excludeFromEarnings) — two orthogonal concepts.
 *
 * Read-only impersonation: while a "View as" session is live the middleware
 * rejects every non-GET request, so the panel mounts in readOnly mode —
 * groups are reviewable but every mutating control is hidden.
 */
import { Layers } from "lucide-react";
import { useImpersonation } from "@/components/ImpersonationBanner";
import {
  ManualMatchPanel,
  type MatchPanelEndpoints,
} from "@/components/campaigns/ManualMatchPanel";

/**
 * An optional postedAt window for the brand matching family — scopes the
 * panel's lists AND its canonical money to one pay cycle. ISO strings;
 * start is inclusive, end exclusive (the pay-cycle boundary contract —
 * see lib/posted-window.ts).
 */
export interface MatchPanelWindow {
  start: string;
  end: string;
}

/**
 * The brand-scoped matching API family for one creator. Response shapes are
 * identical to the creator-side /api/unified-videos family, so the shared
 * ManualMatchPanel consumes either without change. Pass `window` to scope
 * every list + the earnings breakdown to one pay cycle's postedAt window
 * (the payments-page roster); omit it for the full-history panel (the
 * creator detail page — byte-identical URLs to before).
 */
export function brandMatchPanelEndpoints(
  creatorId: string,
  window?: MatchPanelWindow,
): MatchPanelEndpoints {
  const base = `/api/brand/creators/${encodeURIComponent(creatorId)}/matching`;
  const w = window
    ? `start=${encodeURIComponent(window.start)}&end=${encodeURIComponent(window.end)}&`
    : "";
  return {
    matchedUrl: `${base}?${w}limit=50`,
    unmatchedUrl: (platform) =>
      `${base}/unmatched?${w}${platform ? `platform=${platform}&` : ""}limit=100`,
    createUrl: `${base}/create`,
    addLinkUrl: (groupId) => `${base}/${groupId}/link`,
    removeLinkUrl: (groupId, linkId) => `${base}/${groupId}/link/${linkId}`,
    // Canonical per-video money for the panel's payout chips + total — the
    // SAME breakdown the Video Ledger reads (shared pay math; the creator
    // sees identical numbers on their own campaign page). Windowed, the
    // aggregate bonus + attribution run over the cycle's posts only, so the
    // panel total agrees with the roster row's live cycle total.
    earningsUrl: `/api/brand/creators/${encodeURIComponent(creatorId)}/videos${
      window
        ? `?start=${encodeURIComponent(window.start)}&end=${encodeURIComponent(window.end)}`
        : ""
    }`,
    // Brand-lens thumbnail self-heal (B4) — same member-visibility scope as
    // the matching reads, enforced server-side.
    thumbnailUrl: (postId) =>
      `/api/brand/posts/${encodeURIComponent(postId)}/thumbnail`,
    // Click-to-edit pay pill — the SAME override route the Video Ledger's
    // click-to-edit uses (guarded brand authz, group-propagated server-side;
    // any member post id addresses the whole group).
    overrideRequest: ({ postId }, override) =>
      postId
        ? {
            url: `/api/brand/posts/${encodeURIComponent(postId)}/override`,
            body: { override },
          }
        : null,
  };
}

interface BrandMatchingLibraryProps {
  creatorId: string;
  /**
   * Bump to silently reload the panel's lists from OUTSIDE — the page bumps
   * its matchVersion when the ledger's verbs (match/split/irrelevant/
   * override) change grouping-relevant data, so the library never shows
   * stale groups next to a fresh ledger.
   */
  refreshToken?: number;
  /**
   * Fired after any change inside the library (match/unmatch, irrelevant
   * toggle, pay override) so the page can refresh every surface that depends
   * on grouping (the ledger, hero totals, charts, cadence dedup).
   */
  onChanged?: () => void;
}

/**
 * The full matching library, INLINE inside the combined Videos card (the page
 * passes this as CreatorVideoBreakdown's `matchingSlot`). No card shell, no
 * big duplicate header — the Videos card is the one and only shell; this
 * segment carries just a slim sub-heading above the shared panel.
 */
export function BrandMatchingLibrary({
  creatorId,
  refreshToken,
  onChanged,
}: BrandMatchingLibraryProps) {
  const { readOnly } = useImpersonation();

  return (
    <section aria-label="Matching library">
      <div className="mb-4 flex items-start gap-3">
        <Layers className="mt-0.5 h-4 w-4 shrink-0 text-blue-500 dark:text-blue-400" />
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-themed">
            Matching library
          </h3>
          <p className="mt-1 text-xs text-themed-muted">
            Review how this creator&apos;s videos are linked across Instagram,
            TikTok, YouTube and Facebook. A linked group counts once, on its
            best-performing platform.
            {readOnly
              ? " Read-only while a View-as session is live."
              : ""}
          </p>
        </div>
      </div>

      <ManualMatchPanel
        open
        variant="inline"
        endpoints={brandMatchPanelEndpoints(creatorId)}
        readOnly={readOnly}
        // BRAND-only "Mark Irrelevant" support: POST flags / DELETE undoes.
        // Flagged posts render muted with a red Irrelevant badge, can't join
        // new manual matches, and drop out of payouts + every brand stat.
        irrelevantUrl={(postId) =>
          `/api/brand/posts/${encodeURIComponent(postId)}/irrelevant`
        }
        refreshToken={refreshToken}
        // Inline variant: there is nothing to close; the panel lives as long
        // as the Videos card does.
        onClose={() => {}}
        onMatched={() => onChanged?.()}
        onChanged={() => onChanged?.()}
      />
    </section>
  );
}
