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
 *   * Tabs: All | Trend | Public Creator. Switching a tab resets the
 *     accumulated list and the cursor (start fresh).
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
} from "lucide-react";
import { format, parseISO } from "date-fns";
import {
  SlideoutPanel,
  SLIDEOUT_LAYER_ELEVATED,
} from "@/components/ui/SlideoutPanel";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { InstagramIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { ReferenceFromUrlInput } from "@/components/posts/ReferenceFromUrlInput";
import { EmbedFrame } from "@/components/posts/ReferenceVideoViewer";
import { useReferenceTranscript } from "@/components/posts/useReferenceTranscript";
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
  type InspirationVideoPage,
  type ReferenceVideoCard,
  type ReferenceVideoSnapshot,
  type ReferenceVideoTabFilter,
  type ReferenceVideoType,
} from "@/lib/planner/reference-video";

// ─── Props ──────────────────────────────────────────────────────────────────

export interface InspirationPickerPanelProps {
  readonly postId: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onPicked: (update: {
    type: ReferenceVideoType;
    referenceVideoId: string;
    snapshot: ReferenceVideoSnapshot;
  }) => void;
  /**
   * Optional pending-state signal. Called with `pending=true` when an
   * attach PATCH starts and `pending=false` when it settles (success
   * OR failure). The parent table uses this to mark the row in a Set
   * so a concurrently-resolving 15s poll doesn't clobber the newly
   * attached reference (codex-review-pass-3-2).
   */
  readonly onPendingChange?: (postId: string, pending: boolean) => void;
}

const TABS: ReadonlyArray<{ id: ReferenceVideoTabFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "trend", label: "Trend" },
  { id: "public_creator", label: "Creators" },
];

const PAGE_SIZE = 24;
const COLUMN_COUNT = 2;

// ─── Component ──────────────────────────────────────────────────────────────

export function InspirationPickerPanel({
  postId,
  open,
  onClose,
  onPicked,
  onPendingChange,
}: InspirationPickerPanelProps) {
  const toast = useToast();

  // Tab + search.
  const [tab, setTab] = useState<ReferenceVideoTabFilter>("all");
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
    setItems([]);
    setCursor(null);
    setHasMore(true);
    setFocusIndex(0);
    setPreviewCard(null);
    fetchPage(tab, null, true);
  }, [open, tab, fetchPage]);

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
        try {
          const body = (await res.json()) as {
            referenceVideoSnapshot?: ReferenceVideoSnapshot | null;
          };
          if (body?.referenceVideoSnapshot) snapshot = body.referenceVideoSnapshot;
        } catch {
          /* keep local snapshot */
        }
        onPicked({
          type: card.type,
          referenceVideoId: card.id,
          snapshot,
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
      title={previewCard ? "Preview video" : "Pick a reference video"}
      width="max-w-xl"
      // This panel opens ON TOP of the Post Planner slideout. Without the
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
      ) : (
      <div className="space-y-4">
        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Source filter"
          className="inline-flex items-center gap-1 p-1 surface-secondary rounded-lg w-fit"
        >
          {TABS.map((t) => {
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
          {loading && <Spinner size="sm" />}
          {!loading && !hasMore && filtered.length > 0 && (
            <div className="text-[10px] text-themed-dim uppercase tracking-wider">
              end of list
            </div>
          )}
        </div>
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
    transcriptSupported,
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
            disabled={!transcriptSupported || transcribing}
            aria-describedby={
              !transcriptSupported ? "picker-transcript-unsupported" : undefined
            }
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
          {!transcriptSupported && (
            <span
              id="picker-transcript-unsupported"
              className="text-[10px] text-themed-dim"
            >
              Transcripts are only available for creator videos.
            </span>
          )}
          {transcriptSupported && transcriptStatus && (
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

      {/* Transcript / error */}
      {transcript && (
        <div className="rounded-lg border border-themed bg-black/5 dark:bg-white/5 p-3 max-h-48 overflow-y-auto">
          <pre className="text-xs text-themed-muted whitespace-pre-wrap font-sans">
            {transcript}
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
