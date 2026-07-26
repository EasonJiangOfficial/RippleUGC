"use client";

/**
 * InspirationPickerPanel — Notion-style right-side slide-in for picking a
 * reference video from the Pro-gated inspiration catalogue.
 *
 * Sources:
 *   * TrendVideo            — niche-wide discovered corpus
 *   * PublicCreatorVideo    — per-creator scraped video
 *
 * Wire:
 *   * GET  /api/inspiration/videos?cursor=&limit=&type= — Pro-gated.
 *   * PATCH /api/posts/[id]/reference-video — Pro-gated, links / unlinks.
 *
 * UX:
 *   * Tabs: All | Trending | Creator accounts (+ "This campaign" when the post
 *     belongs to a campaign). Switching a tab resets the accumulated list and
 *     the cursor (start fresh). A one-line hint under the tab row says what
 *     the ACTIVE tab is showing — see TAB_HINTS.
 *   * "All" is newest-first but round-robined across creators server-side, so
 *     one prolific creator can't own the first page; "Trending" is ranked by
 *     engagement velocity, not recency. Both live in
 *     lib/inspiration/videos-list.ts.
 *   * Search field — client-side substring filter over what's loaded
 *     (server-side search is a follow-up).
 *   * Infinite scroll via IntersectionObserver on a sentinel at the
 *     bottom of the grid. Stops fetching when `nextCursor` is null.
 *   * Keyboard: ArrowUp/Down/Left/Right navigate the grid, Enter selects.
 *   * Esc closes (handled by a window keydown listener in addition to
 *     SlideoutPanel's backdrop click).
 *   * Click outside the panel (the backdrop) cancels selection.
 *
 * Error handling:
 *   * 403 on PATCH (non-Pro) → "Pro required" toast + upgrade link.
 *   * Other 4xx/5xx on PATCH → toast the server's error message, leave
 *     the panel open so the user can retry.
 *   * Listing fetch failure → inline retry button in the grid area.
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import {
  Search,
  X as XIcon,
  AlertTriangle,
  ChevronRight,
  ArrowLeft,
  FileText,
  ExternalLink,
  Link as LinkIcon,
  Check,
  Eye,
  Heart,
  Plus,
  Loader2,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import {
  SlideoutPanel,
  SLIDEOUT_LAYER_ELEVATED,
} from "@/components/ui/SlideoutPanel";
import { Spinner } from "@/components/ui/Spinner";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { InstagramIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { ReferenceFromUrlInput } from "@/components/posts/ReferenceFromUrlInput";
import { EmbedFrame } from "@/components/posts/ReferenceVideoViewer";
import { useReferenceTranscript } from "@/components/posts/useReferenceTranscript";
import { normalizeScriptSentences } from "@/lib/planner/script-sentences";
import {
  copyLinkLabel,
  deriveEmbed,
  filterInspirationByQuery,
  keyForCard,
  mergeInspirationPages,
  nextFocusIndex,
  resolveCopyLinkUrl,
  safeExternalHref,
  snapshotFromCard,
  viewOnLabel,
  formatReferenceMetric,
  decodeSnapshot,
  type InspirationVideoPage,
  type ReferenceVideoCard,
  type ReferenceVideoSnapshot,
  type ReferenceVideoTabFilter,
  type ReferenceVideoType,
} from "@/lib/planner/reference-video";
import {
  normaliseCampaignVideos,
  isCampaignSourceScraping,
  buildCampaignAttachBody,
  type CampaignVideoCard,
  type CampaignInspirationSourceWire,
  type CampaignInspirationPlatform,
} from "@/lib/inspiration/campaign-videos";

// ─── Props ──────────────────────────────────────────────────────────────────

export interface InspirationPickerPanelProps {
  readonly postId: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onPicked: (update: {
    type: ReferenceVideoType;
    referenceVideoId: string;
    snapshot: ReferenceVideoSnapshot;
    /** The post's script AFTER the attach — the server auto-fills it from the
     *  reference's stored transcript when the script was empty. Parents use it
     *  to reflect the fill immediately instead of waiting for the next poll. */
    script?: string | null;
    /** The post's caption AFTER the attach — the server auto-fills it from the
     *  reference's caption (hashtags stripped) when the caption was empty. */
    description?: string | null;
  }) => void;
  /**
   * Optional pending-state signal. Called with `pending=true` when an
   * attach PATCH starts and `pending=false` when it settles (success
   * OR failure). The parent table uses this to mark the row in a Set
   * so a concurrently-resolving 15s poll doesn't clobber the newly
   * attached reference (codex-review-pass-3-2).
   */
  readonly onPendingChange?: (postId: string, pending: boolean) => void;
  /**
   * The post's campaign id. When set, a "This campaign" tab is shown FIRST —
   * it browses the campaign's own scraped inspiration videos and lets the user
   * attach one as a reference (via the from-url route) OR use its transcript.
   * Null/undefined ⇒ no campaign tab (zero change for campaign-less posts).
   */
  readonly campaignId?: string | null;
  /**
   * Called when the user picks "Use transcript" on an inspiration video. The
   * planner slideout uses it to fill the Script field. Omit to hide the action.
   */
  readonly onUseTranscript?: (transcript: string, videoId: string) => void;
}

/** Catalogue tabs PLUS the campaign-only "campaign" tab. */
type PickerTab = ReferenceVideoTabFilter | "campaign";

const TABS: ReadonlyArray<{ id: ReferenceVideoTabFilter; label: string }> = [
  { id: "all", label: "All" },
  // "Trend" → "Trending": the tab is now ranked by engagement velocity (the
  // same trendScore the Inspiration page's "Trending Now" uses), not by how
  // recently we scraped the row.
  { id: "trend", label: "Trending" },
  // "Creators" meant nothing on its own — it is backed by PublicCreatorVideo,
  // i.e. the recent posts of specific creator ACCOUNTS in the shared
  // inspiration library (admin-curated popular creators, accounts added as
  // campaign inspiration sources, and anything attached by pasting a link).
  { id: "public_creator", label: "Creator accounts" },
];

/**
 * One short line under the tab row saying what the ACTIVE tab is showing.
 * The owner's report was "there's a tab called 'creators', what does that even
 * mean" — a self-explanatory label fixes that one tab, this fixes the class.
 *
 * Wording is deliberately literal about scope: the creator library is GLOBAL
 * (PublicCreator has no user relation — `@@unique([platform, username])`), so
 * it is "the inspiration library", never "creators you track".
 */
const TAB_HINTS: Record<PickerTab, string> = {
  campaign: "Videos scraped from the inspiration accounts added to this campaign.",
  all: "Everything in the inspiration library, newest first and spread across creators.",
  trend:
    "The fastest-moving videos right now — ranked by views per hour, same as Trending Now on the Inspiration page.",
  public_creator:
    "Recent posts from individual creator accounts in the inspiration library.",
};

const PAGE_SIZE = 24;
const COLUMN_COUNT = 2;
/** How many campaign videos to show before "Show more" (the endpoint returns
 *  ALL of them in one response, so we page locally). */
const CAMPAIGN_PAGE_SIZE = 12;

// ─── Component ──────────────────────────────────────────────────────────────

export function InspirationPickerPanel({
  postId,
  open,
  onClose,
  onPicked,
  onPendingChange,
  campaignId,
  onUseTranscript,
}: InspirationPickerPanelProps) {
  const toast = useToast();

  const hasCampaignTab = Boolean(campaignId);
  // Full tab set — "This campaign" first when a campaign is in scope.
  const tabs: ReadonlyArray<{ id: PickerTab; label: string }> = useMemo(
    () =>
      hasCampaignTab
        ? [{ id: "campaign", label: "This campaign" }, ...TABS]
        : TABS,
    [hasCampaignTab],
  );

  // Tab + search. Default to the campaign tab when present (that's the post's
  // own inspiration — the most relevant starting point).
  const [tab, setTab] = useState<PickerTab>(hasCampaignTab ? "campaign" : "all");
  const [query, setQuery] = useState("");

  // Listing state — accumulated across pages.
  const [items, setItems] = useState<readonly ReferenceVideoCard[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Pending PATCH (debounce double-clicks). State is for rendering the
  // disabled/loading state on the card; the REF is the actual lock —
  // state updates are async and two rapid clicks can race the state
  // setter and both pass the guard (codex-review-3).
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const submittingKeyRef = useRef<string | null>(null);
  // Monotonic sequence so a late-arriving response from a superseded
  // request can't clobber a newer one.
  const submitSeq = useRef(0);

  // Keyboard focus index inside the filtered grid.
  const [focusIndex, setFocusIndex] = useState(0);

  // When set, the panel shows an inline preview of this card (playback +
  // transcript + attach) instead of the grid — this is the "click a video →
  // attach OR transcribe" prompt. Cleared on Back / panel open.
  const [previewCard, setPreviewCard] = useState<ReferenceVideoCard | null>(
    null,
  );

  // Refs.
  const fetchSeq = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);

  // ─── Campaign inspiration tab state ──────────────────────────────────────
  const [campaignSources, setCampaignSources] = useState<
    readonly CampaignInspirationSourceWire[]
  >([]);
  const [campaignLoading, setCampaignLoading] = useState(false);
  const [campaignError, setCampaignError] = useState<string | null>(null);
  const [campaignVisible, setCampaignVisible] = useState(CAMPAIGN_PAGE_SIZE);
  const [previewCampaignCard, setPreviewCampaignCard] =
    useState<CampaignVideoCard | null>(null);
  // Add-source form (mirrors InspirationSection).
  const [newUsername, setNewUsername] = useState("");
  const [newPlatform, setNewPlatform] =
    useState<CampaignInspirationPlatform>("INSTAGRAM");
  const [addingSource, setAddingSource] = useState(false);
  const [addSourceError, setAddSourceError] = useState<string | null>(null);
  const campaignFetchSeq = useRef(0);

  const campaignCards = useMemo(
    () => normaliseCampaignVideos(campaignSources),
    [campaignSources],
  );
  const anyScraping = useMemo(
    () => campaignSources.some((s) => isCampaignSourceScraping(s)),
    [campaignSources],
  );

  // Fetch ALL campaign inspiration (the endpoint returns every source's videos
  // in one response — no cursor). `showSpinner=false` for background polls.
  const fetchCampaign = useCallback(
    async (showSpinner: boolean) => {
      if (!campaignId) return;
      const mySeq = ++campaignFetchSeq.current;
      if (showSpinner) setCampaignLoading(true);
      setCampaignError(null);
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/inspiration`);
        if (mySeq !== campaignFetchSeq.current) return; // stale
        if (!res.ok) {
          let msg = "Failed to load campaign inspiration.";
          try {
            const eb = (await res.json()) as { error?: string };
            if (eb?.error) msg = eb.error;
          } catch {
            /* ignore */
          }
          setCampaignError(msg);
          return;
        }
        const body = (await res.json()) as {
          sources?: readonly CampaignInspirationSourceWire[];
        };
        if (mySeq !== campaignFetchSeq.current) return; // stale
        setCampaignSources(body.sources ?? []);
      } catch (err) {
        if (mySeq !== campaignFetchSeq.current) return;
        setCampaignError(
          err instanceof Error
            ? err.message
            : "Network error loading inspiration.",
        );
      } finally {
        if (mySeq === campaignFetchSeq.current && showSpinner) {
          setCampaignLoading(false);
        }
      }
    },
    [campaignId],
  );

  // Poll every 4s while any source is still scraping (mirrors InspirationSection).
  useEffect(() => {
    if (!open || tab !== "campaign" || !anyScraping) return;
    const interval = setInterval(() => {
      void fetchCampaign(false);
    }, 4000);
    return () => clearInterval(interval);
  }, [open, tab, anyScraping, fetchCampaign]);

  // Add an inspiration source (competitor account) to this campaign.
  const handleAddSource = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const username = newUsername.trim();
      if (!username || !campaignId) return;
      setAddingSource(true);
      setAddSourceError(null);
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/inspiration`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, platform: newPlatform }),
        });
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        if (!res.ok) {
          setAddSourceError(
            data && typeof data.error === "string"
              ? data.error
              : "Failed to add source.",
          );
          return;
        }
        setNewUsername("");
        // Refresh — the new source is still scraping, so the poll kicks in.
        await fetchCampaign(false);
      } catch {
        setAddSourceError("Network error.");
      } finally {
        setAddingSource(false);
      }
    },
    [newUsername, newPlatform, campaignId, fetchCampaign],
  );

  // Attach a campaign inspiration video as a reference — POST its postUrl to
  // the existing from-url route (no new enum). Reuses the SAME lock + pending
  // signal as the catalogue attach so rapid clicks can't double-POST.
  const handleAttachCampaign = useCallback(
    async (card: CampaignVideoCard) => {
      const body = buildCampaignAttachBody(card);
      if (!body) return; // no postUrl → not attachable
      if (submittingKeyRef.current) return;
      submittingKeyRef.current = card.id;
      setSubmittingKey(card.id);
      const mySeq = ++submitSeq.current;
      onPendingChange?.(postId, true);
      try {
        const res = await fetch(
          `/api/posts/${postId}/reference-video/from-url`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        if (mySeq !== submitSeq.current) return; // superseded
        if (!res.ok) {
          if (res.status === 403) {
            toast.error(
              "Reference videos are a Pro feature. Upgrade to enable.",
            );
          } else if (res.status === 429) {
            toast.error("Too many attaches — wait a moment and try again.");
          } else if (res.status === 400) {
            toast.error("That link can't be attached as a reference.");
          } else {
            let msg = "Failed to attach reference video.";
            try {
              const eb = (await res.json()) as { error?: string };
              if (eb?.error) msg = eb.error;
            } catch {
              /* ignore */
            }
            toast.error(msg);
          }
          return;
        }
        const data = (await res.json()) as {
          referenceVideoType?: ReferenceVideoType | null;
          referenceVideoId?: string | null;
          referenceVideoSnapshot?: unknown;
          script?: string | null;
          description?: string | null;
        };
        if (!data.referenceVideoType || !data.referenceVideoId) {
          toast.error("Attach failed — please try again.");
          return;
        }
        const snapshot: ReferenceVideoSnapshot =
          decodeSnapshot(data.referenceVideoSnapshot) ?? {
            title: card.caption,
            thumbnailUrl: card.thumbnailUrl,
            videoUrl: card.postUrl,
            postUrl: card.postUrl,
            platform: card.platform,
            createdAt: new Date().toISOString(),
          };
        onPicked({
          type: data.referenceVideoType,
          referenceVideoId: data.referenceVideoId,
          snapshot,
          script: data.script,
          description: data.description,
        });
      } catch (err) {
        if (mySeq !== submitSeq.current) return;
        toast.error(
          err instanceof Error
            ? err.message
            : "Network error attaching reference.",
        );
      } finally {
        if (mySeq === submitSeq.current) {
          submittingKeyRef.current = null;
          setSubmittingKey(null);
        }
        onPendingChange?.(postId, false);
      }
    },
    [postId, toast, onPicked, onPendingChange],
  );

  // Use a campaign video's transcript (fills the planner Script field).
  const handleUseCampaignTranscript = useCallback(
    (card: CampaignVideoCard) => {
      if (card.transcript && onUseTranscript) {
        onUseTranscript(card.transcript, card.id);
        onClose();
      }
    },
    [onUseTranscript, onClose],
  );

  // ─── Fetch one page ─────────────────────────────────────────────────────

  const fetchPage = useCallback(
    async (
      nextTab: ReferenceVideoTabFilter,
      nextCursor: string | null,
      replaceList: boolean,
    ) => {
      const mySeq = ++fetchSeq.current;
      setLoading(true);
      setLoadError(null);
      try {
        const params = new URLSearchParams({
          type: nextTab,
          limit: String(PAGE_SIZE),
        });
        if (nextCursor) params.set("cursor", nextCursor);
        const res = await fetch(`/api/inspiration/videos?${params.toString()}`);
        if (mySeq !== fetchSeq.current) return; // stale
        if (!res.ok) {
          let msg = "Failed to load inspiration videos.";
          try {
            const body = (await res.json()) as { error?: string };
            if (body?.error) msg = body.error;
          } catch {
            /* ignore */
          }
          if (res.status === 403) {
            msg = "Inspiration videos are a Pro feature.";
          }
          setLoadError(msg);
          if (replaceList) setItems([]);
          setHasMore(false);
          return;
        }
        const page = (await res.json()) as InspirationVideoPage;
        if (mySeq !== fetchSeq.current) return; // stale
        setItems((prev) =>
          replaceList ? page.items : mergeInspirationPages(prev, page.items),
        );
        setCursor(page.nextCursor);
        setHasMore(Boolean(page.nextCursor));
        if (replaceList) setFocusIndex(0);
      } catch (err) {
        if (mySeq !== fetchSeq.current) return;
        setLoadError(
          err instanceof Error ? err.message : "Network error loading videos.",
        );
        setHasMore(false);
      } finally {
        if (mySeq === fetchSeq.current) setLoading(false);
      }
    },
    [],
  );

  // ─── Initial load + tab switch reset ────────────────────────────────────

  useEffect(() => {
    if (!open) return;
    // Reset BOTH previews on every (re)open / tab switch so a stale preview
    // from another tab never lingers.
    setPreviewCard(null);
    setPreviewCampaignCard(null);
    if (tab === "campaign") {
      setCampaignVisible(CAMPAIGN_PAGE_SIZE);
      void fetchCampaign(true);
      return;
    }
    setItems([]);
    setCursor(null);
    setHasMore(true);
    setFocusIndex(0);
    // `tab` is narrowed to a catalogue filter here (campaign returned above).
    fetchPage(tab, null, true);
  }, [open, tab, fetchPage, fetchCampaign]);

  // ─── Infinite scroll via IntersectionObserver ────────────────────────────

  const sentinelCallback = useCallback(
    (node: HTMLDivElement | null) => {
      // Disconnect previous observer when the sentinel changes — IO
      // doesn't re-fire on a node it's already observing if React
      // re-attaches it after a re-render with the same ref.
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      sentinelRef.current = node;
      if (!node) return;
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry?.isIntersecting) return;
          if (loading || !hasMore || loadError) return;
          // The campaign tab has no keyset pagination (and isn't rendered here),
          // so never drive the catalogue fetch from it. Also narrows `tab` to a
          // catalogue filter for fetchPage.
          if (tab === "campaign") return;
          fetchPage(tab, cursor, false);
        },
        { rootMargin: "200px" },
      );
      observer.observe(node);
      observerRef.current = observer;
    },
    [tab, cursor, hasMore, loading, loadError, fetchPage],
  );

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      if (observerRef.current) observerRef.current.disconnect();
    };
  }, []);

  // ─── Filter ─────────────────────────────────────────────────────────────

  const filtered = useMemo(
    () => filterInspirationByQuery(items, query),
    [items, query],
  );

  // Keep focus in range when the filtered list shrinks (e.g. user typed
  // a query that excludes the currently-focused card).
  useEffect(() => {
    if (focusIndex >= filtered.length) {
      setFocusIndex(filtered.length === 0 ? 0 : filtered.length - 1);
    }
  }, [filtered.length, focusIndex]);

  // ─── Pick (PATCH /api/posts/[id]/reference-video) ───────────────────────

  const handlePick = useCallback(
    async (card: ReferenceVideoCard) => {
      const key = keyForCard(card);
      // Ref-based lock — state updates are async, so two rapid clicks
      // can race past a `if (submittingKey)` guard. The ref is set
      // synchronously here so the second click sees the lock immediately
      // (codex-review-3).
      if (submittingKeyRef.current) return;
      submittingKeyRef.current = key;
      setSubmittingKey(key);
      const mySeq = ++submitSeq.current;
      // Mark the post as having a pending mutation so a stale 15s poll
      // resolving after our PATCH commits doesn't clobber the newly
      // attached reference (codex-review-pass-3-2).
      onPendingChange?.(postId, true);
      try {
        const res = await fetch(
          `/api/posts/${postId}/reference-video`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              type: card.type,
              referenceVideoId: card.id,
            }),
          },
        );
        // Late-arriving response from a superseded request is dropped
        // (codex-review-3): if the user clicked card A, cancelled by
        // clicking card B via the inner lock, then a third response
        // from a future race shouldn't toast/select.
        if (mySeq !== submitSeq.current) return;
        if (!res.ok) {
          let msg = "Failed to attach reference video.";
          try {
            const body = (await res.json()) as { error?: string };
            if (body?.error) msg = body.error;
          } catch {
            /* ignore */
          }
          if (res.status === 403) {
            toast.error(
              "Reference videos are a Pro feature. Upgrade to enable.",
            );
          } else {
            toast.error(msg);
          }
          return;
        }
        // Server returns the canonical snapshot — fall back to the local
        // snapshot if the parse fails (shouldn't happen, but defensive).
        let snapshot: ReferenceVideoSnapshot = snapshotFromCard(card);
        let script: string | null | undefined;
        let description: string | null | undefined;
        try {
          const body = (await res.json()) as {
            referenceVideoSnapshot?: ReferenceVideoSnapshot | null;
            script?: string | null;
            description?: string | null;
          };
          if (body?.referenceVideoSnapshot) snapshot = body.referenceVideoSnapshot;
          script = body?.script;
          description = body?.description;
        } catch {
          /* keep local snapshot */
        }
        onPicked({
          type: card.type,
          referenceVideoId: card.id,
          snapshot,
          script,
          description,
        });
      } catch (err) {
        if (mySeq !== submitSeq.current) return;
        toast.error(
          err instanceof Error
            ? err.message
            : "Network error attaching reference.",
        );
      } finally {
        if (mySeq === submitSeq.current) {
          submittingKeyRef.current = null;
          setSubmittingKey(null);
        }
        // Always clear pending — even on cancellation by a superseding
        // submit — so the row doesn't get stuck in the merger forever.
        onPendingChange?.(postId, false);
      }
    },
    [postId, toast, onPicked, onPendingChange],
  );

  // ─── Paste-a-link attach (POST .../reference-video/from-url) ─────────────
  //
  // The from-url endpoint already attaches the reference and returns the
  // canonical snapshot. We forward it through `onPicked` so the linked-state
  // render path is identical to picking an existing library card. The
  // endpoint always points at a PublicCreatorVideo, but we trust the
  // returned `type`. When the snapshot fails to decode (shouldn't happen)
  // we synthesize an empty-but-valid one so the optimistic UI still renders.
  const handleAttachedFromUrl = useCallback(
    (update: {
      type: ReferenceVideoType;
      referenceVideoId: string;
      snapshot: ReferenceVideoSnapshot | null;
    }) => {
      const snapshot: ReferenceVideoSnapshot = update.snapshot ?? {
        title: null,
        thumbnailUrl: null,
        videoUrl: null,
        postUrl: null,
        platform: null,
        createdAt: new Date().toISOString(),
      };
      onPicked({
        type: update.type,
        referenceVideoId: update.referenceVideoId,
        snapshot,
      });
    },
    [onPicked],
  );

  // ─── Keyboard navigation ────────────────────────────────────────────────

  const handleGridKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (filtered.length === 0) return;
      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight"
      ) {
        e.preventDefault();
        const next = nextFocusIndex(
          focusIndex,
          e.key,
          filtered.length,
          COLUMN_COUNT,
        );
        setFocusIndex(next);
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const card = filtered[focusIndex];
        if (card) setPreviewCard(card);
      }
    },
    [filtered, focusIndex],
  );

  // Esc support — SlideoutPanel doesn't listen for Escape, so we add it here.
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);

  // ─── Render ─────────────────────────────────────────────────────────────

  return (
    <SlideoutPanel
      open={open}
      onClose={onClose}
      title={
        previewCard || previewCampaignCard
          ? "Preview video"
          : "Inspiration & references"
      }
      width="max-w-xl"
      // This panel opens ON TOP of the Auto Poster slideout. Without the
      // elevated layer it shares the base z-index and renders BEHIND the
      // planner — the user clicks an inspiration video and sees nothing.
      layer={SLIDEOUT_LAYER_ELEVATED}
    >
      {previewCard ? (
        <PickerPreview
          card={previewCard}
          attaching={submittingKey === keyForCard(previewCard)}
          onBack={() => setPreviewCard(null)}
          onAttach={() => handlePick(previewCard)}
        />
      ) : previewCampaignCard ? (
        <CampaignPreview
          card={previewCampaignCard}
          attaching={submittingKey === previewCampaignCard.id}
          canUseTranscript={Boolean(onUseTranscript)}
          onBack={() => setPreviewCampaignCard(null)}
          onAttach={() => handleAttachCampaign(previewCampaignCard)}
          onUseTranscript={() =>
            handleUseCampaignTranscript(previewCampaignCard)
          }
        />
      ) : (
      <div className="space-y-4">
        {/* Tabs + a one-line explainer for whichever tab is active */}
        <div className="space-y-1.5">
          <div
            role="tablist"
            aria-label="Source filter"
            // flex-wrap: four tabs ("This campaign" / All / Trending /
            // Creator accounts) can exceed the slideout width on narrow
            // viewports — wrapping beats horizontal overflow.
            className="inline-flex flex-wrap items-center gap-1 p-1 surface-secondary rounded-lg w-fit max-w-full"
          >
            {tabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t.id)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 ${
                    active
                      ? "bg-[var(--surface)] text-themed shadow-sm"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          <p
            className="text-[11px] leading-snug text-themed-dim"
            data-testid="picker-tab-hint"
          >
            {TAB_HINTS[tab]}
          </p>
        </div>

        {tab === "campaign" ? (
          <CampaignTabContent
            cards={campaignCards}
            loading={campaignLoading}
            error={campaignError}
            visible={campaignVisible}
            scraping={anyScraping}
            submittingKey={submittingKey}
            onShowMore={() =>
              setCampaignVisible((v) => v + CAMPAIGN_PAGE_SIZE)
            }
            onRetry={() => void fetchCampaign(true)}
            onPreview={(c) => setPreviewCampaignCard(c)}
            username={newUsername}
            onUsernameChange={setNewUsername}
            platform={newPlatform}
            onPlatformChange={setNewPlatform}
            adding={addingSource}
            addError={addSourceError}
            onAddSource={handleAddSource}
          />
        ) : (
          <>
        {/* Search */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-dim" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title or platform…"
            aria-label="Search reference videos"
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-themed text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-600/40"
          />
        </div>

        {/* Paste-a-link — scrape + attach a video that isn't in the library
         * yet. On success the panel closes via the same onPicked path as
         * picking an existing card. */}
        <div>
          <ReferenceFromUrlInput
            postId={postId}
            onAttached={handleAttachedFromUrl}
            onPendingChange={onPendingChange}
            compact
          />
          <p className="text-[10px] text-themed-dim mt-1">
            Or paste a link to a video that isn&apos;t listed below.
          </p>
        </div>

        {/* Grid — semantically a list of selectable items, visually a 2-col
         * CSS grid. We use role="list" + role="listitem" on the container
         * and let each card stay a native <button>. The old role="grid" /
         * role="gridcell" pattern stripped the button semantics from the
         * cards and didn't define a row structure — AT couldn't model
         * "selectable video buttons" reliably (codex-review-5). */}
        <div
          role="list"
          aria-label="Inspiration videos"
          tabIndex={0}
          onKeyDown={handleGridKeyDown}
          className="grid grid-cols-2 gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 rounded-lg p-0.5"
        >
          {filtered.map((card, idx) => (
            <div key={keyForCard(card)} role="listitem">
              <Card
                card={card}
                focused={idx === focusIndex}
                submitting={submittingKey === keyForCard(card)}
                onClick={() => setPreviewCard(card)}
              />
            </div>
          ))}
        </div>

        {/* Empty state */}
        {!loading && !loadError && filtered.length === 0 && (
          <div className="text-center text-sm text-themed-dim py-6">
            {query.trim()
              ? "No matches. Try a different search."
              : "No inspiration videos yet."}
          </div>
        )}

        {/* Error state */}
        {loadError && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-700 dark:text-red-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="flex-1">
              <div>{loadError}</div>
              {loadError.toLowerCase().includes("pro") && (
                <Link
                  href="/billing"
                  className="inline-flex items-center gap-1 mt-2 text-xs font-medium underline"
                >
                  Upgrade to Pro
                  <ChevronRight className="w-3 h-3" />
                </Link>
              )}
              <button
                type="button"
                // Inside the catalogue branch `tab` is already narrowed to a
                // catalogue filter (the campaign tab renders a different block).
                onClick={() => fetchPage(tab, null, true)}
                className="ml-2 mt-2 text-xs font-medium underline"
              >
                Retry
              </button>
            </div>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setLoadError(null)}
              className="ml-auto p-0.5 rounded text-themed-dim hover:text-themed"
            >
              <XIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Sentinel + loading indicator */}
        <div ref={sentinelCallback} className="py-3 flex justify-center">
          {loading && <RippleLoader variant="inline" />}
          {!loading && !hasMore && filtered.length > 0 && (
            <div className="text-[10px] text-themed-dim uppercase tracking-wider">
              end of list
            </div>
          )}
        </div>
          </>
        )}
      </div>
      )}
    </SlideoutPanel>
  );
}

// ─── Card ──────────────────────────────────────────────────────────────────

function PlatformGlyph({ platform }: { platform: string }) {
  const common = "w-3.5 h-3.5";
  switch (platform.toLowerCase()) {
    case "instagram":
      return <InstagramIcon className={`${common} text-[var(--color-instagram)]`} />;
    case "tiktok":
      return <TikTokIcon className={`${common} text-themed`} />;
    case "youtube":
      return <YouTubeIcon className={common} />;
    default:
      return (
        <span className="text-[10px] text-themed-dim uppercase">
          {platform.slice(0, 2)}
        </span>
      );
  }
}

interface CardProps {
  readonly card: ReferenceVideoCard;
  readonly focused: boolean;
  readonly submitting: boolean;
  readonly onClick: () => void;
}

function Card({ card, focused, submitting, onClick }: CardProps) {
  const date = useMemo(() => {
    try {
      return format(parseISO(card.createdAt), "MMM d, yyyy");
    } catch {
      return "";
    }
  }, [card.createdAt]);

  // Views/likes badges so the user can spot high-performers to model.
  // formatReferenceMetric returns null for absent/zero → badge hidden.
  const views = formatReferenceMetric(card.viewCount);
  const likes = formatReferenceMetric(card.likeCount);

  return (
    <button
      // Native button — no role override. The visual "focused" state is
      // a Tailwind ring, not real DOM focus, so we expose it via
      // aria-pressed for AT (the row IS pressed-style-selected when it's
      // the keyboard-navigated item). codex-review-5.
      type="button"
      aria-pressed={focused}
      aria-label={`Preview ${card.title?.trim() || "untitled"}`}
      onClick={onClick}
      disabled={submitting}
      className={`group flex flex-col text-left w-full rounded-lg border border-themed overflow-hidden surface-card hover:border-blue-600/40 transition-colors ${
        focused ? "ring-2 ring-blue-600/60" : ""
      } ${submitting ? "opacity-60 cursor-wait" : ""}`}
    >
      <div className="aspect-[9/16] bg-black/10 dark:bg-white/5 relative overflow-hidden">
        {card.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={card.thumbnailUrl}
            alt=""
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-themed-dim text-[10px]">
            no preview
          </div>
        )}
        <div className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/60 backdrop-blur-sm">
          <PlatformGlyph platform={card.platform} />
        </div>
        {views && (
          <div className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
            <Eye className="h-2.5 w-2.5" aria-hidden />
            <span>{views}</span>
            {likes && (
              <>
                <Heart className="ml-0.5 h-2.5 w-2.5" aria-hidden />
                <span>{likes}</span>
              </>
            )}
          </div>
        )}
      </div>
      <div className="p-2 space-y-0.5">
        <div className="text-[11px] font-medium text-themed truncate">
          {card.title?.trim() || "Untitled"}
        </div>
        <div className="text-[10px] text-themed-dim">{date}</div>
      </div>
    </button>
  );
}

// ─── Inline preview ──────────────────────────────────────────────────────────
//
// Shown when a card is clicked: play the video, attach it as the reference, OR
// pull its transcript — all without leaving the picker. Transcription reuses
// the same hook + 202-polling as the attached-reference viewer; attaching
// reuses the parent's handlePick (so the linked-state render path is identical
// to picking from the grid).

interface PickerPreviewProps {
  readonly card: ReferenceVideoCard;
  readonly attaching: boolean;
  readonly onBack: () => void;
  readonly onAttach: () => void | Promise<void>;
}

function PickerPreview({ card, attaching, onBack, onAttach }: PickerPreviewProps) {
  const toast = useToast();
  const snapshot = useMemo(() => snapshotFromCard(card), [card]);
  const effectiveUrl = snapshot.videoUrl ?? snapshot.postUrl;
  const embed = useMemo(
    () => deriveEmbed({ platform: snapshot.platform, videoUrl: effectiveUrl }),
    [snapshot.platform, effectiveUrl],
  );
  const {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    budgetExhausted,
    requestTranscript,
  } = useReferenceTranscript({
    referenceType: card.type,
    referenceVideoId: card.id,
  });

  const externalHref = safeExternalHref(effectiveUrl);

  // Copy the IG/TikTok source link so the user doesn't have to open the video
  // and copy the URL by hand. Picker cards carry only `videoUrl` (postUrl is
  // null), so resolveCopyLinkUrl falls back to it; the button is hidden when
  // neither field is a safe external URL.
  const copyUrl = resolveCopyLinkUrl(snapshot);
  const [copied, setCopied] = useState(false);
  const handleCopyLink = useCallback(async () => {
    if (!copyUrl) return;
    try {
      await navigator.clipboard.writeText(copyUrl);
      setCopied(true);
      toast.success("Link copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy link");
    }
  }, [copyUrl, toast]);

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1 text-xs font-medium text-themed-dim hover:text-themed"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to list
      </button>

      {/* Playback */}
      <div className="rounded-xl overflow-hidden bg-black aspect-[9/16] max-h-[50vh]">
        <EmbedFrame embed={embed} snapshot={snapshot} externalUrl={effectiveUrl} />
      </div>

      {/* Title + platform + open-original */}
      <div className="space-y-1">
        <div className="text-sm font-medium text-themed">
          {snapshot.title?.trim() || "Untitled"}
        </div>
        <div className="flex items-center gap-2 text-xs text-themed-dim">
          <span className="uppercase tracking-wider">
            {snapshot.platform ?? "-"}
          </span>
          {externalHref && (
            <a
              href={externalHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 underline"
            >
              {viewOnLabel(snapshot.platform)}
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      </div>

      {/* Actions — attach OR transcribe */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          onClick={() => void onAttach()}
          disabled={attaching}
        >
          {attaching ? (
            <span className="inline-flex items-center gap-2">
              <Spinner size="sm" />
              Attaching…
            </span>
          ) : (
            "Attach as reference"
          )}
        </Button>

        <div className="inline-flex flex-col items-start gap-0.5">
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
                {transcript ? "Show transcript" : "Get transcript"}
              </span>
            )}
          </Button>
          {transcriptStatus && (
            <span
              className="text-[10px] text-themed-dim"
              role="status"
              aria-live="polite"
            >
              {transcriptStatus}
            </span>
          )}
        </div>

        {/* Copy IG/TikTok source link */}
        {copyUrl && (
          <Button
            type="button"
            variant="secondary"
            onClick={handleCopyLink}
          >
            <span className="inline-flex items-center gap-2">
              {copied ? (
                <Check className="w-4 h-4" />
              ) : (
                <LinkIcon className="w-4 h-4" />
              )}
              {copied ? "Copied" : copyLinkLabel(snapshot.platform)}
            </span>
          </Button>
        )}
      </div>

      {/* Transcript / error — display-only reflow, one sentence per line;
       *  the stored transcript itself is never mutated. */}
      {transcript && (
        <div className="rounded-lg border border-themed bg-black/5 dark:bg-white/5 p-3 max-h-48 overflow-y-auto">
          <pre
            data-testid="transcript-text"
            className="text-xs text-themed-muted whitespace-pre-wrap font-sans"
          >
            {normalizeScriptSentences(transcript)}
          </pre>
        </div>
      )}
      {transcriptError && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-xs text-red-700 dark:text-red-300">
          {transcriptError}
        </div>
      )}
    </div>
  );
}

// ─── Campaign tab ─────────────────────────────────────────────────────────────
//
// Browses the campaign's OWN scraped inspiration videos (a different source than
// the catalogue) + an add-source form. Each video → preview → attach as a
// reference (via from-url) OR use its transcript.

interface CampaignTabContentProps {
  readonly cards: readonly CampaignVideoCard[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly visible: number;
  readonly scraping: boolean;
  readonly submittingKey: string | null;
  readonly onShowMore: () => void;
  readonly onRetry: () => void;
  readonly onPreview: (card: CampaignVideoCard) => void;
  readonly username: string;
  readonly onUsernameChange: (v: string) => void;
  readonly platform: CampaignInspirationPlatform;
  readonly onPlatformChange: (p: CampaignInspirationPlatform) => void;
  readonly adding: boolean;
  readonly addError: string | null;
  readonly onAddSource: (e: React.FormEvent) => void;
}

function CampaignTabContent({
  cards,
  loading,
  error,
  visible,
  scraping,
  submittingKey,
  onShowMore,
  onRetry,
  onPreview,
  username,
  onUsernameChange,
  platform,
  onPlatformChange,
  adding,
  addError,
  onAddSource,
}: CampaignTabContentProps) {
  const shown = cards.slice(0, visible);
  return (
    <div className="space-y-4">
      {/* Add an inspiration source */}
      <form onSubmit={onAddSource} className="space-y-2">
        <p className="text-[11px] text-themed-dim">
          Add a creator to pull their recent videos — then attach one as a
          reference or use its transcript.
        </p>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg surface-secondary p-0.5 shrink-0">
            {(["INSTAGRAM", "TIKTOK"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => onPlatformChange(p)}
                aria-pressed={platform === p}
                className={`px-2 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                  platform === p
                    ? "bg-[var(--surface)] text-themed shadow-sm"
                    : "text-themed-dim hover:text-themed-muted"
                }`}
              >
                {p === "INSTAGRAM" ? (
                  <InstagramIcon className="w-3.5 h-3.5" />
                ) : (
                  <TikTokIcon className="w-3.5 h-3.5" />
                )}
                {p === "INSTAGRAM" ? "IG" : "TikTok"}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={username}
            onChange={(e) => onUsernameChange(e.target.value)}
            placeholder="@username"
            aria-label="Inspiration creator username"
            className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-themed text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-600/40"
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={adding || !username.trim()}
          >
            {adding ? (
              <Spinner size="sm" />
            ) : (
              <span className="inline-flex items-center gap-1">
                <Plus className="w-4 h-4" />
                Add
              </span>
            )}
          </Button>
        </div>
        {addError && (
          <p className="text-[11px] text-red-600 dark:text-red-400">{addError}</p>
        )}
      </form>

      {/* Scrape-in-progress hint */}
      {scraping && (
        <div className="flex items-center gap-2 text-xs text-themed-dim">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Fetching the latest videos…
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-700 dark:text-red-300 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            {error}
            <button
              type="button"
              onClick={onRetry}
              className="ml-2 text-xs font-medium underline"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Grid */}
      {shown.length > 0 && (
        <div
          role="list"
          aria-label="Campaign inspiration videos"
          className="grid grid-cols-2 gap-3"
        >
          {shown.map((card) => (
            <div key={card.id} role="listitem">
              <CampaignCard
                card={card}
                submitting={submittingKey === card.id}
                onClick={() => onPreview(card)}
              />
            </div>
          ))}
        </div>
      )}

      {/* Show more (local paging — endpoint returns all at once) */}
      {cards.length > visible && (
        <div className="flex justify-center">
          <Button type="button" variant="secondary" onClick={onShowMore}>
            Show more
          </Button>
        </div>
      )}

      {/* Loading */}
      {loading && shown.length === 0 && (
        <div className="py-6 flex justify-center">
          <RippleLoader variant="inline" />
        </div>
      )}

      {/* Empty */}
      {!loading && !scraping && !error && cards.length === 0 && (
        <div className="text-center text-sm text-themed-dim py-6">
          No inspiration videos yet. Add a creator above to browse their recent
          posts.
        </div>
      )}
    </div>
  );
}

interface CampaignCardProps {
  readonly card: CampaignVideoCard;
  readonly submitting: boolean;
  readonly onClick: () => void;
}

function CampaignCard({ card, submitting, onClick }: CampaignCardProps) {
  const date = useMemo(() => {
    try {
      return format(parseISO(card.postedAt), "MMM d, yyyy");
    } catch {
      return "";
    }
  }, [card.postedAt]);
  const views = formatReferenceMetric(card.viewCount);
  const likes = formatReferenceMetric(card.likeCount);
  return (
    <button
      type="button"
      aria-label={`Preview ${card.caption?.trim() || "untitled"}`}
      onClick={onClick}
      disabled={submitting}
      className={`group flex flex-col text-left w-full rounded-lg border border-themed overflow-hidden surface-card hover:border-blue-600/40 transition-colors ${
        submitting ? "opacity-60 cursor-wait" : ""
      }`}
    >
      <div className="aspect-[9/16] bg-black/10 dark:bg-white/5 relative overflow-hidden">
        {card.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={card.thumbnailUrl}
            alt=""
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-themed-dim text-[10px]">
            no preview
          </div>
        )}
        <div className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/60 backdrop-blur-sm">
          <PlatformGlyph platform={card.platform} />
        </div>
        {views && (
          <div className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
            <Eye className="h-2.5 w-2.5" aria-hidden />
            <span>{views}</span>
            {likes && (
              <>
                <Heart className="ml-0.5 h-2.5 w-2.5" aria-hidden />
                <span>{likes}</span>
              </>
            )}
          </div>
        )}
      </div>
      <div className="p-2 space-y-0.5">
        <div className="text-[11px] font-medium text-themed truncate">
          {card.caption?.trim() || "Untitled"}
        </div>
        <div className="text-[10px] text-themed-dim flex items-center gap-1 truncate">
          <span className="truncate">@{card.sourceUsername}</span>
          {date && (
            <>
              <span>·</span>
              <span className="shrink-0">{date}</span>
            </>
          )}
        </div>
      </div>
    </button>
  );
}

// ─── Campaign preview ─────────────────────────────────────────────────────────

interface CampaignPreviewProps {
  readonly card: CampaignVideoCard;
  readonly attaching: boolean;
  readonly canUseTranscript: boolean;
  readonly onBack: () => void;
  readonly onAttach: () => void | Promise<void>;
  readonly onUseTranscript: () => void;
}

function CampaignPreview({
  card,
  attaching,
  canUseTranscript,
  onBack,
  onAttach,
  onUseTranscript,
}: CampaignPreviewProps) {
  const snapshot: ReferenceVideoSnapshot = useMemo(
    () => ({
      title: card.caption,
      thumbnailUrl: card.thumbnailUrl,
      videoUrl: card.postUrl,
      postUrl: card.postUrl,
      platform: card.platform,
      createdAt: card.postedAt,
    }),
    [card],
  );
  const effectiveUrl = snapshot.videoUrl ?? snapshot.postUrl;
  const embed = useMemo(
    () => deriveEmbed({ platform: snapshot.platform, videoUrl: effectiveUrl }),
    [snapshot.platform, effectiveUrl],
  );
  const externalHref = safeExternalHref(effectiveUrl);
  const views = formatReferenceMetric(card.viewCount);
  const likes = formatReferenceMetric(card.likeCount);

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1 text-xs font-medium text-themed-dim hover:text-themed"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to list
      </button>

      {/* Playback */}
      <div className="rounded-xl overflow-hidden bg-black aspect-[9/16] max-h-[50vh]">
        <EmbedFrame embed={embed} snapshot={snapshot} externalUrl={effectiveUrl} />
      </div>

      {/* Title + platform + metrics + open-original */}
      <div className="space-y-1">
        <div className="text-sm font-medium text-themed">
          {snapshot.title?.trim() || "Untitled"}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-themed-dim">
          <span className="uppercase tracking-wider">
            {snapshot.platform ?? "-"}
          </span>
          {views && (
            <span className="inline-flex items-center gap-1">
              <Eye className="w-3 h-3" />
              {views}
            </span>
          )}
          {likes && (
            <span className="inline-flex items-center gap-1">
              <Heart className="w-3 h-3" />
              {likes}
            </span>
          )}
          {externalHref && (
            <a
              href={externalHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 underline"
            >
              {viewOnLabel(snapshot.platform)}
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      </div>

      {/* Actions — attach OR use transcript */}
      <div className="flex flex-wrap items-center gap-2">
        {card.canAttach && (
          <Button
            type="button"
            variant="primary"
            onClick={() => void onAttach()}
            disabled={attaching}
          >
            {attaching ? (
              <span className="inline-flex items-center gap-2">
                <Spinner size="sm" />
                Attaching…
              </span>
            ) : (
              "Attach as reference"
            )}
          </Button>
        )}
        {canUseTranscript && card.transcript && (
          <Button type="button" variant="secondary" onClick={onUseTranscript}>
            <span className="inline-flex items-center gap-2">
              <FileText className="w-4 h-4" />
              Use transcript
            </span>
          </Button>
        )}
      </div>

      {!card.canAttach && (
        <p className="text-[11px] text-themed-dim">
          This video has no shareable link, so it can&apos;t be attached as a
          reference{card.transcript ? " — but you can use its transcript." : "."}
        </p>
      )}

      {/* Transcript — display-only reflow, one sentence per line; the
       *  stored transcript itself is never mutated. */}
      {card.transcript && (
        <div className="rounded-lg border border-themed bg-black/5 dark:bg-white/5 p-3 max-h-48 overflow-y-auto">
          <pre
            data-testid="transcript-text"
            className="text-xs text-themed-muted whitespace-pre-wrap font-sans"
          >
            {normalizeScriptSentences(card.transcript)}
          </pre>
        </div>
      )}
    </div>
  );
}
