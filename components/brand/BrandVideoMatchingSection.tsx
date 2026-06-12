"use client";

/**
 * Brand-side "Video Matching" segment for the creator-detail page's combined
 * Videos card (rendered INSIDE CreatorVideoBreakdown via its `matchingSlot`
 * prop — it deliberately has NO card shell of its own; the owner asked for
 * the ledger and matching to be ONE card).
 *
 * Gives a brand the SAME cross-platform matching surface creators have on
 * their campaign page: review the creator's UnifiedVideo groups (auto +
 * manual), unmatch a single platform out of a group, fill a group's missing
 * platform, and build new manual matches across the four platform columns.
 * It reuses the shared ManualMatchPanel (components/campaigns) verbatim —
 * only the API endpoints differ, pointed at the brand-scoped
 * /api/brand/creators/[id]/matching family which enforces brand authz
 * server-side (brand membership + brand-campaign scope).
 *
 * This is about CROSS-PLATFORM GROUPING (which posts are the same video).
 * It is deliberately separate from the ledger table's Match/Unmatch toggle
 * in the same card, which controls payout INCLUSION
 * (PlatformPost.excludeFromEarnings) — two orthogonal concepts.
 *
 * Read-only impersonation: while a "View as" session is live the middleware
 * rejects every non-GET request, so the panel is opened in readOnly mode —
 * groups are reviewable but every mutating control is hidden.
 */
import { useCallback, useEffect, useState } from "react";
import { Layers } from "lucide-react";
import { Button } from "@/components/ui/Button";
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

interface BrandVideoMatchingSectionProps {
  creatorId: string;
  /**
   * Fired after any match/unmatch so the page can refresh the surfaces that
   * depend on grouping (earnings breakdown, cadence dedup).
   */
  onChanged?: () => void;
}

export function BrandVideoMatchingSection({
  creatorId,
  onChanged,
}: BrandVideoMatchingSectionProps) {
  const { readOnly } = useImpersonation();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<{
    matched: number;
    unmatched: number;
  } | null>(null);

  const endpoints = brandMatchPanelEndpoints(creatorId);
  const { matchedUrl } = endpoints;
  const unmatchedAllUrl = endpoints.unmatchedUrl();

  // Lightweight summary — group / orphan totals so the brand can see at a
  // glance whether anything needs review before opening the panel.
  const loadCounts = useCallback(async () => {
    try {
      const [matchedRes, unmatchedRes] = await Promise.all([
        fetch(matchedUrl),
        fetch(unmatchedAllUrl),
      ]);
      if (!matchedRes.ok || !unmatchedRes.ok) {
        setCounts(null);
        return;
      }
      const [matched, unmatched] = await Promise.all([
        matchedRes.json(),
        unmatchedRes.json(),
      ]);
      setCounts({
        matched: typeof matched.total === "number" ? matched.total : 0,
        unmatched: typeof unmatched.total === "number" ? unmatched.total : 0,
      });
    } catch {
      // Summary is best-effort — the panel itself surfaces load errors.
      setCounts(null);
    }
  }, [matchedUrl, unmatchedAllUrl]);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

  // Any change inside the panel invalidates the summary AND the page's
  // grouping-dependent surfaces.
  const handleChanged = useCallback(() => {
    void loadCounts();
    onChanged?.();
  }, [loadCounts, onChanged]);

  return (
    <div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <Layers className="mt-0.5 h-4 w-4 shrink-0 text-blue-500 dark:text-blue-400" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-themed">
              Video Matching
            </h3>
            <p className="mt-1 text-xs text-themed-muted">
              Review how this creator&apos;s videos are linked across
              Instagram, TikTok, YouTube and Facebook. A linked group counts
              once, on its best-performing platform.
            </p>
            <p className="mt-1 text-xs text-themed-dim">
              {counts
                ? `${counts.matched} matched group${
                    counts.matched !== 1 ? "s" : ""
                  } · ${counts.unmatched} unmatched video${
                    counts.unmatched !== 1 ? "s" : ""
                  }`
                : "Match status unavailable"}
            </p>
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="gap-2 shrink-0"
          onClick={() => setOpen(true)}
          // Opening the panel is GET-only — safe during read-only "View as"
          // (the panel itself hides every mutating control via readOnly).
          allowDuringImpersonation
          title={
            readOnly
              ? "Review this creator's video matches (read-only while viewing as)"
              : "Review and edit this creator's cross-platform video matches"
          }
        >
          <Layers className="h-4 w-4" />
          {readOnly ? "View Matches" : "Manage Matching"}
        </Button>
      </div>

      <ManualMatchPanel
        open={open}
        endpoints={endpoints}
        readOnly={readOnly}
        // BRAND-only "Mark Irrelevant" support: POST flags / DELETE undoes.
        // Flagged posts render muted with a red Irrelevant badge, can't join
        // new manual matches, and drop out of payouts + every brand stat.
        irrelevantUrl={(postId) =>
          `/api/brand/posts/${encodeURIComponent(postId)}/irrelevant`
        }
        onClose={() => setOpen(false)}
        onMatched={() => {
          setOpen(false);
          handleChanged();
        }}
        onChanged={handleChanged}
      />
    </div>
  );
}
