"use client";

/**
 * AddToPlannerSlideout — right-side slide-out opened by clicking a Trending
 * Now tile, or a tile in InspirationCard, on the inspiration page. Below the
 * `lg` breakpoint: a single column, top to bottom. At `lg` and up: two
 * columns side by side (mirrors VideoPreviewSlideout.tsx's layout) — a
 * narrow left column holding the planner controls, and the right column
 * holding VideoInsightsPanel with the script directly beneath it.
 *
 *   1. Preview — InlineVideoPlayer plays the video ON RIPPLEUGC (native
 *      <video>, resolved server-side via /api/inspiration/video/[id]/play —
 *      see lib/inspiration/media-proxy.ts). No "View on Instagram/TikTok"
 *      link alongside a WORKING player — the owner's explicit ask is that a
 *      viewer never has to leave the app to watch it. A playback FAILURE is
 *      different: `postUrl` is passed through so InlineVideoPlayer's failed
 *      state can offer a platform-appropriate "Open on <Platform>" fallback
 *      rather than a dead end (see InlineVideoPlayer.tsx's module doc — this
 *      applies to any platform, not just INSTAGRAM, since TikTok/YouTube
 *      failures here are permanent, not transient).
 *   2. Script — VideoTranscriptSection, rendered in the RIGHT column directly
 *      beneath VideoInsightsPanel's post details. It has moved twice and both
 *      reasons still bind: it was first wedged into the 280px control column
 *      (owner: "hella cramped, maybe make it span the entire thing"), so it
 *      became a full-width band under both columns — which fixed the width but
 *      broke the grouping, reading as an unrelated block (owner: "the script
 *      should show up below the stuff in this section, right now it's in a
 *      whole different section for some reason"). Living in the insights
 *      column satisfies both: that column is `flex-1`, far wider than 280px,
 *      and the script now sits with the content it belongs to. Do NOT hoist it
 *      back out to full-width.
 *
 *      A STORED script shows with no click at all. The owner's question was
 *      "can you just show the script already? Whenever it's enriching it,
 *      doesn't it get the script already?" — it does, and the insights payload
 *      this slide-out already fetches carries it, so displaying it costs no
 *      extra request and no ASR budget. The on-demand transcribe control
 *      (shared useReferenceTranscript hook, valid for BOTH TrendVideo and
 *      PublicCreatorVideo — the route dispatches on referenceType) is offered
 *      ONLY when there is no stored script: pressing it is what spends ASR
 *      budget, so it must never appear next to text we already hold.
 *   3. Add to post planner — pick a campaign, then:
 *        a. POST  /api/posts/draft { campaignId }            → draft { id }
 *        b. PATCH /api/posts/[id]/reference-video            → link this video
 *      The server auto-fills the draft's script from the video's stored
 *      transcript when one exists; the success toast reflects that.
 *   4. VideoInsightsPanel — performance numbers, why the video is trending,
 *      post details (SAME component VideoPreviewSlideout uses). This is the
 *      owner's metrics ask, THIRD time round: prior asks produced
 *      VideoInsightsPanel, but it was wired into only VideoPreviewSlideout
 *      (Popular Creators / Trending Formats) — this slide-out (Trending Now /
 *      InspirationCard), the one the owner's screenshot was actually of, had
 *      no metrics at all. Do NOT re-remove this panel on a future reading of
 *      "minimal" — the owner has now asked for it three times. It also hands
 *      the stored script up via `onTranscript`, which is what feeds step 2
 *      without a second request.
 *
 * Wire:
 *   * GET   /api/campaigns — fetched once per open; COMMUNITY-org campaigns
 *     are filtered out (drafts belong to the creator's own/brand campaigns).
 *   * POST  /api/posts/draft — 410 when the optimistic-drafts flag is off,
 *     429 when rate-limited; both are toasted verbatim-friendly.
 *   * PATCH /api/posts/[id]/reference-video — `.strict()` schema: the body is
 *     EXACTLY { type, referenceVideoId }. 403 = Pro gate → toast the error.
 *   * GET   /api/inspiration/video/[id]/insights — fetched by VideoInsightsPanel
 *     itself (not here) once it mounts; see that component's + video-insights.ts's
 *     module docs for the full field-availability contract. Both `TrendingItem`
 *     sources this slide-out ever receives (`TREND_VIDEO` via `trendingThumbType`
 *     → `"TREND_VIDEO"`, `PUBLIC_CREATOR` → `"PUBLIC_CREATOR_VIDEO"`) are valid
 *     `VideoInsightsSource` values — no cast needed.
 *
 * Error handling: every failure path toasts and leaves the panel open so the
 * user can retry; the campaign listing has its own inline retry.
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronDown, FileText, Plus } from "lucide-react";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { InlineVideoPlayer } from "@/components/inspiration/InlineVideoPlayer";
import { VideoInsightsPanel } from "@/components/inspiration/VideoInsightsPanel";
import { useReferenceTranscript } from "@/components/posts/useReferenceTranscript";
import { VideoTranscriptSection } from "@/components/inspiration/VideoTranscriptSection";
import { type ReferenceVideoSnapshot } from "@/lib/planner/reference-video";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
// Leaf module, NOT "./TrendingNowSection" — importing the section back from
// here is what created the TDZ import cycle. See ./trending-item.ts.
import { trendingThumbType, type TrendingItem } from "./trending-item";
import { formatHandle } from "@/lib/platform-display";

// ─── Props ──────────────────────────────────────────────────────────────────

export interface AddToPlannerSlideoutProps {
  /** The trending video to act on. Null = the slide-out is closed. */
  readonly item: TrendingItem | null;
  readonly onClose: () => void;
}

// ─── Wire shapes ────────────────────────────────────────────────────────────

/** The subset of GET /api/campaigns rows this panel reads. */
interface CampaignWire {
  readonly id: string;
  readonly name: string;
  readonly brand?: { readonly orgType?: string | null } | null;
}

interface CampaignOption {
  readonly id: string;
  readonly name: string;
}

// ─── Panel shell ────────────────────────────────────────────────────────────

export function AddToPlannerSlideout({
  item,
  onClose,
}: AddToPlannerSlideoutProps) {
  const open = item !== null;

  // Retain the last non-null item so the panel's slide-out EXIT animation
  // doesn't flash empty — SlideoutPanel keeps the children mounted until the
  // exit transition finishes, but `item` is already null by then.
  const [renderedItem, setRenderedItem] = useState<TrendingItem | null>(item);
  if (item !== null && item !== renderedItem) setRenderedItem(item);

  // Esc support — SlideoutPanel doesn't listen for Escape, so we add it here
  // (same pattern as InspirationPickerPanel).
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);

  return (
    <SlideoutPanel
      open={open}
      onClose={onClose}
      title="Add to Auto Poster"
      // Widened from max-w-3xl alongside VideoPreviewSlideout, originally so
      // the SCRIPT could span the full panel below both columns instead of
      // being wedged into the 280px control column — the owner's words:
      // "hella cramped, maybe make it span the entire thing". The script has
      // since moved again (see the module doc): it now lives INSIDE the
      // insights column rather than spanning both, but this width is still
      // load-bearing for it — the insights column is what gives the script
      // its line length now, so narrowing `max-w-5xl` back down would
      // reintroduce the original "hella cramped" complaint one level down.
      // Do not narrow it without a visual re-check. `width` only caps
      // `w-full`, so mobile is unchanged.
      width="max-w-5xl"
    >
      {renderedItem && (
        // Keyed by video id so switching tiles resets transcript/campaign
        // state even if the panel never fully closed in between.
        <AddToPlannerBody
          key={renderedItem.id}
          item={renderedItem}
          onClose={onClose}
        />
      )}
    </SlideoutPanel>
  );
}

// ─── Body (mounted while open) ──────────────────────────────────────────────

function AddToPlannerBody({
  item,
  onClose,
}: {
  readonly item: TrendingItem;
  readonly onClose: () => void;
}) {
  const toast = useToast();

  // TREND_VIDEO | PUBLIC_CREATOR_VIDEO — the same mapping the tile grid uses
  // for the self-healing thumbnail; doubles as the reference-video enum.
  const refType = trendingThumbType(item.source);

  // Snapshot used for title + the InlineVideoPlayer's poster. The thumbnail
  // routes through the SELF-HEALING /api/thumbnail so an expired IG/TikTok
  // CDN URL is recovered instead of rendering blank. Actual playback does NOT
  // use this snapshot's videoUrl/postUrl — it's resolved server-side by
  // InlineVideoPlayer via /api/inspiration/video/[id]/play (see
  // lib/inspiration/media-proxy.ts), which never trusts a stored URL as-is.
  const snapshot = useMemo<ReferenceVideoSnapshot>(
    () => ({
      title: item.caption,
      thumbnailUrl: selfHealingThumbUrl(item.id, refType, item.thumbnailUrl),
      videoUrl: null,
      postUrl: item.postUrl,
      platform: item.platform,
      createdAt: new Date().toISOString(),
    }),
    [item, refType],
  );

  const {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    budgetExhausted,
    requestTranscript,
  } = useReferenceTranscript({
    referenceType: refType,
    referenceVideoId: item.id,
  });

  // The ALREADY-STORED script, handed up by VideoInsightsPanel out of the
  // insights payload it fetches anyway. This is what makes the script visible
  // without a click: enrichment has usually already produced one, and asking
  // the user to press a button to reveal text we are holding is the thing the
  // owner objected to.
  const [storedTranscript, setStoredTranscript] = useState<string | null>(null);

  // A freshly-transcribed result wins over the stored one — if the user did
  // press the button, it is because there was nothing stored to show.
  const effectiveTranscript = transcript ?? storedTranscript;

  // ─── Campaign picker ──────────────────────────────────────────────────────

  const [campaigns, setCampaigns] = useState<readonly CampaignOption[]>([]);
  const [campaignsLoading, setCampaignsLoading] = useState(true);
  const [campaignsError, setCampaignsError] = useState<string | null>(null);
  const [campaignId, setCampaignId] = useState("");

  const fetchCampaigns = useCallback(async () => {
    setCampaignsLoading(true);
    setCampaignsError(null);
    try {
      const res = await fetch("/api/campaigns");
      if (!res.ok) throw new Error("Failed to load UGC deals");
      const data = (await res.json()) as readonly CampaignWire[];
      // COMMUNITY-org campaigns are metrics-only surfaces — drafts can't be
      // planned into them. The endpoint already omits archived campaigns.
      const eligible = data
        .filter((c) => c.brand?.orgType !== COMMUNITY_ORG_TYPE)
        .map((c) => ({ id: c.id, name: c.name }));
      setCampaigns(eligible);
      setCampaignId((prev) => prev || (eligible[0]?.id ?? ""));
    } catch (err) {
      setCampaignsError(
        err instanceof Error ? err.message : "Failed to load UGC deals",
      );
    } finally {
      setCampaignsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchCampaigns();
  }, [fetchCampaigns]);

  const selectedCampaign = useMemo(
    () => campaigns.find((c) => c.id === campaignId) ?? null,
    [campaigns, campaignId],
  );

  // ─── Add flow ─────────────────────────────────────────────────────────────

  // State renders the button's busy label; the REF is the actual lock —
  // state updates are async and two rapid clicks can both pass a state-only
  // guard (same submittingKeyRef/submitSeq pattern as InspirationPickerPanel).
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  // Monotonic sequence so a late-arriving response from a superseded request
  // can't clobber a newer one.
  const submitSeq = useRef(0);

  const handleAdd = useCallback(async () => {
    if (!selectedCampaign) return;
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    const mySeq = ++submitSeq.current;
    try {
      // Step 1 — create the draft row in the picked campaign.
      const draftRes = await fetch("/api/posts/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignId: selectedCampaign.id }),
      });
      if (mySeq !== submitSeq.current) return; // superseded
      if (!draftRes.ok) {
        if (draftRes.status === 410) {
          toast.error("Planner drafts are temporarily disabled.");
        } else if (draftRes.status === 429) {
          toast.error("Too many requests. Wait a moment and try again.");
        } else {
          let msg = "Failed to create the draft post.";
          try {
            const eb = (await draftRes.json()) as { error?: unknown };
            if (typeof eb?.error === "string") msg = eb.error;
          } catch {
            /* ignore */
          }
          toast.error(msg);
        }
        return;
      }
      const draft = (await draftRes.json().catch(() => null)) as {
        id?: string;
      } | null;
      if (mySeq !== submitSeq.current) return;
      if (!draft?.id) {
        toast.error("Failed to create the draft post.");
        return;
      }

      // Step 2 — attach this video as the draft's reference. `.strict()`
      // schema: the body must be EXACTLY { type, referenceVideoId }.
      const patchRes = await fetch(`/api/posts/${draft.id}/reference-video`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: refType, referenceVideoId: item.id }),
      });
      if (mySeq !== submitSeq.current) return;
      if (!patchRes.ok) {
        // 403 = Pro gate — surface the server's message when it sends one.
        let msg =
          patchRes.status === 403
            ? "Reference videos are a Pro feature. Upgrade to enable."
            : "Failed to attach the reference video.";
        try {
          const eb = (await patchRes.json()) as { error?: unknown };
          if (typeof eb?.error === "string") msg = eb.error;
        } catch {
          /* ignore */
        }
        toast.error(msg);
        return;
      }
      // The link response includes `script` when the server auto-filled the
      // draft's script from the video's stored transcript.
      const linked = (await patchRes.json().catch(() => null)) as {
        script?: unknown;
      } | null;
      if (mySeq !== submitSeq.current) return;
      const scriptFilled =
        typeof linked?.script === "string" && linked.script.trim().length > 0;
      toast.success(
        `Added to ${selectedCampaign.name}${
          scriptFilled ? ". Script auto-filled from the video" : ""
        }`,
      );
      onClose();
    } catch (err) {
      if (mySeq !== submitSeq.current) return;
      toast.error(
        err instanceof Error
          ? err.message
          : "Network error adding to the planner.",
      );
    } finally {
      if (mySeq === submitSeq.current) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }, [selectedCampaign, refType, item.id, toast, onClose]);

  // ─── Render ───────────────────────────────────────────────────────────────

  const noCampaigns =
    !campaignsLoading && !campaignsError && campaigns.length === 0;

  return (
    // Stacked (everything, then insights) below lg; side-by-side at lg+ —
    // same breakpoint/pattern VideoPreviewSlideout.tsx uses. All of the
    // planner-specific controls (video, transcribe, campaign picker, Add)
    // stay together in the LEFT column exactly as before, just narrower —
    // that keeps the Add button directly below them (no scrolling past the
    // insights column's content, which can run long — e.g. a full caption —
    // to reach it) and, below `lg`, keeps the actionable controls ABOVE the
    // read-only insights content in stacking order.
    <div className="space-y-5">
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <div className="space-y-5 lg:w-[280px] lg:shrink-0">
          {/* Playback — plays ON RippleUGC; never a "View on <platform>" link
          alongside a WORKING player. postUrl is passed so a playback FAILURE
          (permanent for TikTok/YouTube, transient for Instagram) isn't a dead
          end — see InlineVideoPlayer.tsx's module doc. */}
          <div className="rounded-xl overflow-hidden bg-black aspect-[9/16] max-h-[50vh]">
            <InlineVideoPlayer
              id={item.id}
              source={refType}
              posterUrl={snapshot.thumbnailUrl}
              platform={item.platform}
              postUrl={item.postUrl}
            />
          </div>

          {/* Title + creator */}
          <div className="space-y-1">
            <div className="text-sm font-medium text-themed">
              {snapshot.title?.trim() || "Untitled"}
            </div>
            <div className="text-xs text-themed-dim">{formatHandle(item.creatorHandle)}</div>
          </div>

          {/* Campaign picker + Add */}
          <div className="space-y-2 border-t border-themed pt-4">
            <label
              htmlFor="planner-campaign-select"
              className="block text-xs font-medium text-themed-muted"
            >
              UGC Deal
            </label>
            {campaignsError ? (
              <div className="flex items-center gap-2 text-xs text-[var(--color-danger)]">
                <span>{campaignsError}</span>
                <button
                  type="button"
                  onClick={() => void fetchCampaigns()}
                  className="font-medium text-themed-muted underline hover:text-themed"
                >
                  Retry
                </button>
              </div>
            ) : (
              <div className="relative">
                <select
                  id="planner-campaign-select"
                  value={campaignId}
                  onChange={(e) => setCampaignId(e.target.value)}
                  disabled={campaignsLoading || campaigns.length === 0}
                  className="w-full appearance-none rounded-xl border border-themed surface-secondary py-2 pl-3 pr-9 text-sm font-medium text-themed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {campaignsLoading ? (
                    <option value="">Loading UGC deals…</option>
                  ) : campaigns.length === 0 ? (
                    <option value="">No UGC deals yet</option>
                  ) : (
                    campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))
                  )}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-dim"
                  aria-hidden
                />
              </div>
            )}

            {/* No `items-start`: that shrank the button to its own text while
                the UGC-deal select above is `w-full`, so the two controls in
                this column disagreed on width. Owner, 2026-08-23: "shuoldnt
                the button be the same size as the selector". Stretch is the
                default, so the column just needs to not opt out of it. */}
            <div className="flex flex-col gap-1">
              <Button
                type="button"
                variant="primary"
                className="w-full justify-center"
                onClick={() => void handleAdd()}
                disabled={submitting || campaignsLoading || !selectedCampaign}
              >
                {submitting ? (
                  <span className="inline-flex items-center gap-2">
                    <Spinner size="sm" />
                    Adding…
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2">
                    <Plus className="w-4 h-4" />
                    Add to Auto Poster
                  </span>
                )}
              </Button>
              {noCampaigns && (
                <span className="text-[10px] text-themed-dim">
                  Create a UGC deal first.
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Performance / why-trending / post-details — the owner's metrics ask,
          same VideoInsightsPanel VideoPreviewSlideout renders, this time on
          the slide-out the owner's screenshot was actually of. It renders no
          transcript UI of its own anymore (that moved to
          VideoTranscriptSection, full-width below) — it only hands the
          stored script up via `onTranscript`, consumed below as
          `storedTranscript` — see the module doc for the full reasoning. */}
        <div className="min-w-0 flex-1 space-y-5">
          <VideoInsightsPanel
            item={{ id: item.id, source: refType, platform: item.platform }}
            onTranscript={setStoredTranscript}
          />

          {/* The script, directly beneath post details INSIDE the insights
          column — not a full-width band under both columns.

          Placement history, because it has moved twice and the reasoning for
          each move still holds:
            1. It started wedged in the 280px control column — owner: "hella
               cramped, maybe make it span the entire thing".
            2. So it became full-width below BOTH columns. That fixed the width
               but broke the grouping: sitting outside the two-column row made
               it read as an unrelated block — owner: "the script should show
               up below the stuff in this section, right now it's in a whole
               different section for some reason".
          Now it lives in the insights column, after POST DETAILS. That keeps
          the generous width of fix 1 (this column is `flex-1`, far wider than
          280px) while restoring the grouping fix 2 lost. Do NOT move it back
          out to full-width — that is the layout the owner just rejected.

          Separately, and unchanged: a STORED script renders on open with no
          click. "Can you just show the script already? Whenever it's enriching
          it, doesn't it get the script already?" — it does; the insights
          payload this slide-out already fetches carries `transcript`, so
          showing it costs no extra request and no ASR spend. The transcribe
          BUTTON is therefore offered ONLY when there is no stored script:
          pressing it is what spends ASR budget, so it must never sit beside
          text we already hold. */}
          <VideoTranscriptSection
            transcript={effectiveTranscript}
            actions={
              effectiveTranscript ? null : (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={requestTranscript}
                  // Budget-exhausted denials must not offer a retry that's a
                  // guaranteed no-op until the daily counter resets — same
                  // reasoning as InlineVideoPlayer's isPermanentlyUnsupported.
                  disabled={transcribing || budgetExhausted}
                >
                  {transcribing ? (
                    <span className="inline-flex items-center gap-2">
                      <Spinner size="sm" />
                      Transcribing…
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-2">
                      <FileText className="w-4 h-4" />
                      Get script
                    </span>
                  )}
                </Button>
              )
            }
          >
            {transcriptStatus && (
              <span
                className="block text-[10px] text-themed-dim"
                role="status"
                aria-live="polite"
              >
                {transcriptStatus}
              </span>
            )}
            {transcriptError && (
              <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] p-3 text-xs text-[var(--color-danger)]">
                {transcriptError}
              </div>
            )}
          </VideoTranscriptSection>
        </div>
      </div>
    </div>
  );
}
