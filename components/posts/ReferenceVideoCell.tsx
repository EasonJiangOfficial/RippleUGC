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
    },
  ) => void;
}

// ─── Component ──────────────────────────────────────────────────────────────

export function ReferenceVideoCell({ post, onChange }: ReferenceVideoCellProps) {
  const toast = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [unlinking, setUnlinking] = useState(false);

  // Decode the snapshot once per change — fall back to the linked-state
  // chip rendering "Untitled" if the JSON is malformed (defensive — the
  // backend writes a strict shape, but old rows or hand-edited DB rows
  // could still produce garbage).
  const snapshot = useMemo(
    () => decodeSnapshot(post.referenceVideoSnapshot),
    [post.referenceVideoSnapshot],
  );

  const isLinked = Boolean(
    post.referenceVideoType && post.referenceVideoId,
  );

  // ─── Unlink ──────────────────────────────────────────────────────────────

  const handleUnlink = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (unlinking) return;
      setUnlinking(true);
      // Snapshot the previous link so we can roll back on failure.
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
          // Roll back.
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
        }
      } catch (err) {
        onChange(post.id, linkBefore);
        toast.error(
          err instanceof Error ? err.message : "Network error removing reference.",
        );
      } finally {
        setUnlinking(false);
      }
    },
    [
      post.id,
      post.referenceVideoType,
      post.referenceVideoId,
      snapshot,
      unlinking,
      onChange,
      toast,
    ],
  );

  // ─── Picker selection ────────────────────────────────────────────────────

  const handlePicked = useCallback(
    (update: {
      type: ReferenceVideoType;
      referenceVideoId: string;
      snapshot: ReferenceVideoSnapshot;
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
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium text-themed-dim hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-600/10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40"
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
          />
        )}
      </>
    );
  }

  // Linked state.
  const title = truncateTitle(snapshot?.title ?? null, 22);
  const thumb = snapshot?.thumbnailUrl ?? null;

  return (
    <>
      <span
        // Use a span (not a button) so the × inside can be a real button —
        // otherwise we'd have a button-in-button a11y violation.
        role="button"
        tabIndex={0}
        onClick={(e) => {
          e.stopPropagation();
          setViewerOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            setViewerOpen(true);
          }
        }}
        className="inline-flex items-center gap-1.5 max-w-[160px] pl-0.5 pr-1 py-0.5 rounded-md bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40"
        aria-label={`View reference video: ${title}`}
      >
        <span className="w-5 h-5 rounded overflow-hidden bg-black/10 dark:bg-white/10 flex items-center justify-center shrink-0">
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
        <span className="text-[10px] text-themed-muted truncate">{title}</span>
        <button
          type="button"
          onClick={handleUnlink}
          disabled={unlinking}
          aria-label="Remove reference video"
          className="shrink-0 ml-0.5 w-4 h-4 inline-flex items-center justify-center rounded text-themed-dim hover:text-red-600 dark:hover:text-red-400 hover:bg-red-600/10 transition-colors disabled:opacity-40"
        >
          <XIcon className="w-3 h-3" />
        </button>
      </span>
      {viewerOpen && snapshot && (
        <ReferenceVideoViewer
          open={viewerOpen}
          onClose={() => setViewerOpen(false)}
          snapshot={snapshot}
          referenceType={post.referenceVideoType!}
          referenceVideoId={post.referenceVideoId!}
          onUnlink={() => {
            // Trigger the same unlink path the × button uses. Close the
            // viewer ourselves; the cell's optimistic change call inside
            // handleUnlink flips to the unlinked state automatically.
            void handleUnlink({
              stopPropagation: () => {},
            } as unknown as React.MouseEvent);
            setViewerOpen(false);
          }}
        />
      )}
    </>
  );
}
