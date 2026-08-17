"use client";

/**
 * ReferenceVideoCell — the planner row's reference-video affordance.
 *
 * Two visual states:
 *
 *   1. UNLINKED — small "+ Add reference" chip. Click → opens the
 *      InspirationPickerPanel.
 *
 *   2. LINKED   — small thumbnail + truncated title + tiny "×" unlink
 *      button. Click on the chip body → opens the ReferenceVideoViewer
 *      modal. Click on the × → unlinks (PATCH ... { type: null,
 *      referenceVideoId: null }).
 *
 * The two heavy panels are dynamically imported on first open so the
 * planner row itself stays cheap to render across hundreds of rows. This
 * also keeps Framer Motion / portal mounts out of the initial paint path.
 *
 * Click-event guarding:
 *   * Every onClick stopPropagation so the parent row's "open slideout"
 *     click handler doesn't fire when the user interacts with the cell.
 *   * The × button uses event.stopPropagation too — otherwise clicking
 *     it would also trigger the chip-open handler (event bubble).
 */
import React, { useCallback, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { Plus, Video, X as XIcon } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import {
  type ReferenceVideoSnapshot,
  type ReferenceVideoType,
  decodeSnapshot,
  truncateTitle,
} from "@/lib/planner/reference-video";

// Heavy panels — code-split so a planner with 200 rows doesn't pay for
// the picker grid + viewer modal until the user actually opens one.
const InspirationPickerPanel = dynamic(
  () =>
    import("@/components/posts/InspirationPickerPanel").then(
      (m) => m.InspirationPickerPanel,
    ),
  { ssr: false },
);
const ReferenceVideoViewer = dynamic(
  () =>
    import("@/components/posts/ReferenceVideoViewer").then(
      (m) => m.ReferenceVideoViewer,
    ),
  { ssr: false },
);

// ─── Props ──────────────────────────────────────────────────────────────────

export interface ReferenceVideoCellPost {
  readonly id: string;
  /** Mirrors prisma's `referenceVideoType` enum (or null when unlinked). */
  readonly referenceVideoType: ReferenceVideoType | null;
  readonly referenceVideoId: string | null;
  /** Raw JSON from the wire — decoded defensively inside this component. */
  readonly referenceVideoSnapshot: unknown;
}

export interface ReferenceVideoCellProps {
  readonly post: ReferenceVideoCellPost;
  /**
   * Called with the post id and the next snapshot (or null on unlink).
   * The parent should optimistically update its local posts array so the
   * row's chip switches instantly without waiting for a refetch.
   */
  readonly onChange: (
    postId: string,
    update: {
      type: ReferenceVideoType | null;
      referenceVideoId: string | null;
      snapshot: ReferenceVideoSnapshot | null;
      /** Post script after an attach (server may auto-fill it from the
       *  reference's transcript) — lets the parent mirror it immediately. */
      script?: string | null;
      /** Post caption after an attach (server may auto-fill it from the
       *  reference's caption, hashtags stripped) — mirrored immediately. */
      description?: string | null;
    },
  ) => void;
  /**
   * Optional pending-state signal. Called with `pending=true` when a
   * PATCH starts and `pending=false` when it settles (success OR
   * rollback). The parent table uses this to mark the row in a Set so
   * a concurrently-resolving 15s poll doesn't clobber the optimistic
   * write (codex-review-pass-2-2). When omitted, the cell is fully
   * standalone.
   */
  readonly onPendingChange?: (postId: string, pending: boolean) => void;
}

// ─── Component ──────────────────────────────────────────────────────────────

export function ReferenceVideoCell({
  post,
  onChange,
  onPendingChange,
}: ReferenceVideoCellProps) {
  const toast = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [unlinking, setUnlinking] = useState(false);

  // Decode the snapshot once per change. Returns null when the JSON is
  // missing / malformed — handled defensively by the linked render below.
  const snapshot = useMemo(
    () => decodeSnapshot(post.referenceVideoSnapshot),
    [post.referenceVideoSnapshot],
  );

  const isLinked = Boolean(
    post.referenceVideoType && post.referenceVideoId,
  );

  // ─── Unlink ──────────────────────────────────────────────────────────────
  //
  // Single source of truth for the PATCH ... { type: null } flow. Used by:
  //   * The × button on the chip (fire-and-forget — no further feedback).
  //   * The viewer's "Unlink" CTA (awaits the boolean so it can suppress
  //     its own success-toast on a rolled-back unlink — codex-review-2:
  //     the viewer was previously firing the success toast BEFORE the
  //     PATCH resolved, so a 4xx/5xx user-visible failure was masked).
  //
  // Returns `true` on success, `false` on failure.
  const performUnlink = useCallback(async (): Promise<boolean> => {
    if (unlinking) return false;
    setUnlinking(true);
    onPendingChange?.(post.id, true);
    const linkBefore = {
      type: post.referenceVideoType,
      referenceVideoId: post.referenceVideoId,
      snapshot,
    };
    onChange(post.id, { type: null, referenceVideoId: null, snapshot: null });
    try {
      const res = await fetch(`/api/posts/${post.id}/reference-video`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: null, referenceVideoId: null }),
      });
      if (!res.ok) {
        onChange(post.id, linkBefore);
        let msg = "Failed to remove reference video.";
        try {
          const body = (await res.json()) as { error?: string };
          if (body?.error) msg = body.error;
        } catch {
          /* ignore non-JSON */
        }
        if (res.status === 403) {
          toast.error("Reference videos are a Pro feature.");
        } else {
          toast.error(msg);
        }
        return false;
      }
      return true;
    } catch (err) {
      onChange(post.id, linkBefore);
      toast.error(
        err instanceof Error ? err.message : "Network error removing reference.",
      );
      return false;
    } finally {
      setUnlinking(false);
      onPendingChange?.(post.id, false);
    }
  }, [
    post.id,
    post.referenceVideoType,
    post.referenceVideoId,
    snapshot,
    unlinking,
    onChange,
    toast,
    onPendingChange,
  ]);

  // × button click handler — stops propagation, kicks off the PATCH
  // without awaiting the result (the chip already flipped optimistically;
  // we don't need to surface a success toast on the chip itself).
  const handleUnlinkClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      void performUnlink();
    },
    [performUnlink],
  );

  // ─── Picker selection ────────────────────────────────────────────────────

  const handlePicked = useCallback(
    (update: {
      type: ReferenceVideoType;
      referenceVideoId: string;
      snapshot: ReferenceVideoSnapshot;
      script?: string | null;
      description?: string | null;
    }) => {
      onChange(post.id, update);
      setPickerOpen(false);
    },
    [post.id, onChange],
  );

  // ─── Render ──────────────────────────────────────────────────────────────

  if (!isLinked) {
    return (
      <>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setPickerOpen(true);
          }}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium text-themed-dim hover:text-[var(--link)] dark:hover:text-[var(--link)] hover:bg-[color-mix(in_srgb,var(--link)_10%,transparent)] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--focus)_40%,transparent)]"
          aria-label="Add reference video"
        >
          <Plus className="w-3 h-3" />
          Add reference
        </button>
        {pickerOpen && (
          <InspirationPickerPanel
            postId={post.id}
            open={pickerOpen}
            onClose={() => setPickerOpen(false)}
            onPicked={handlePicked}
            // Forward the parent's pending tracker so the picker's
            // attach PATCH is poll-race-protected too
            // (codex-review-pass-3-2).
            onPendingChange={onPendingChange}
          />
        )}
      </>
    );
  }

  // Linked state.
  //
  // If the snapshot is missing or malformed (legacy / hand-edited row)
  // the viewer can't render a meaningful body, so we fall back to a chip
  // whose ONLY affordance is the × unlink. Clicking the chip body is a
  // no-op in that case (we don't open a viewer that shows nothing —
  // codex-review-4). aria-disabled + visible copy convey the state.
  const snapshotMissing = snapshot === null;
  const title = snapshotMissing
    ? "Reference unavailable"
    : truncateTitle(snapshot?.title ?? null, 22);
  const thumb = snapshot?.thumbnailUrl ?? null;

  return (
    <>
      {/* Sibling-button layout (codex-pass-3-1):
       *
       *   <div>                              ← non-interactive wrapper
       *     <button>thumb + title</button>   ← opens viewer
       *     <button>×</button>               ← unlinks
       *   </div>
       *
       * The previous structure was a focusable role=button span that
       * wrapped both children — but a `target !== currentTarget` guard
       * meant clicks on the thumb/title (children of the span) didn't
       * count, so only the empty padding around them was clickable.
       * Worse, the inner real <button> inside a role=button is a nested
       * interactive-control a11y violation. Sibling buttons inside a
       * neutral <div> wrapper solve both at once. */}
      <div
        className={`inline-flex items-center gap-1 max-w-[180px] rounded-md bg-black/5 dark:bg-black/5 dark:bg-white/5 transition-colors ${
          snapshotMissing ? "opacity-70" : "hover:bg-black/10 dark:hover:bg-black/10 dark:bg-white/10"
        }`}
      >
        <button
          type="button"
          // Body button — opens viewer when the snapshot is well-formed.
          // For malformed/missing snapshots it's aria-disabled and no-op
          // (the only valid action is removal via the × button).
          onClick={(e) => {
            e.stopPropagation();
            if (!snapshotMissing) setViewerOpen(true);
          }}
          aria-disabled={snapshotMissing ? "true" : undefined}
          aria-label={
            snapshotMissing
              ? `Reference video unavailable: ${title}`
              : `View reference video: ${title}`
          }
          title={
            snapshotMissing
              ? "This reference video is no longer available. Use × to remove it."
              : undefined
          }
          className={`flex items-center gap-1.5 pl-0.5 pr-1 py-0.5 rounded-md text-left min-w-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--focus)_40%,transparent)] ${
            snapshotMissing ? "cursor-not-allowed" : "cursor-pointer"
          }`}
        >
          <span className="w-5 h-5 rounded overflow-hidden bg-black/10 dark:bg-black/10 dark:bg-white/10 flex items-center justify-center shrink-0">
            {thumb ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={thumb}
                alt=""
                className="w-full h-full object-cover"
                loading="lazy"
              />
            ) : (
              <Video className="w-2.5 h-2.5 text-themed-dim" />
            )}
          </span>
          <span className="text-[10px] text-themed-muted truncate">
            {title}
          </span>
        </button>
        <button
          type="button"
          onClick={handleUnlinkClick}
          disabled={unlinking}
          aria-label="Remove reference video"
          className="shrink-0 mr-0.5 w-4 h-4 inline-flex items-center justify-center rounded text-themed-dim hover:text-[var(--color-danger)] dark:hover:text-[var(--color-danger)] hover:bg-[var(--danger-fill)]/10 transition-colors disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--focus)_40%,transparent)]"
        >
          <XIcon className="w-3 h-3" />
        </button>
      </div>
      {viewerOpen && snapshot && (
        <ReferenceVideoViewer
          open={viewerOpen}
          onClose={() => setViewerOpen(false)}
          postId={post.id}
          snapshot={snapshot}
          referenceType={post.referenceVideoType!}
          referenceVideoId={post.referenceVideoId!}
          onUnlink={async () => {
            // Await the PATCH so the viewer can suppress its own
            // success-toast on a rolled-back unlink (codex-review-2).
            // On success the viewer closes; on failure it stays open
            // and the cell's toast.error has already fired.
            const ok = await performUnlink();
            if (ok) setViewerOpen(false);
            return ok;
          }}
        />
      )}
    </>
  );
}
