"use client";

/**
 * ReferenceFromUrlInput — paste a TikTok / Instagram / YouTube link to
 * attach it as a post's reference video. Used in two places:
 *
 *   * InspirationPickerPanel — the post creator's reference picker.
 *   * PlannerSlideout — the existing-post reference area.
 *
 * On submit it POSTs the URL to /api/posts/[id]/reference-video/from-url,
 * which validates the URL, reuses an existing library row when possible, or
 * scrapes the video inline and creates a PublicCreatorVideo. The button
 * shows a spinner and disables while pending. On success the parent gets the
 * attached reference (type + id + snapshot) via `onAttached`; on failure the
 * server's message is shown inline.
 *
 * Styling mirrors the Drive-URL input in PlannerSlideout (input + Button)
 * and reuses @/components/ui/* — no bespoke components.
 */
import React, { useCallback, useRef, useState } from "react";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  type ReferenceVideoSnapshot,
  type ReferenceVideoType,
  decodeSnapshot,
} from "@/lib/planner/reference-video";

export interface ReferenceFromUrlInputProps {
  /** Saved post / draft id to attach the reference to. */
  readonly postId: string;
  /** Called with the attached reference once the POST succeeds. */
  readonly onAttached: (update: {
    type: ReferenceVideoType;
    referenceVideoId: string;
    snapshot: ReferenceVideoSnapshot | null;
    /** The post's script and caption AFTER the attach: the server fills each
     *  one from the reference when it was empty. Forwarded so the open form
     *  can show the fill without a reopen. */
    script?: string | null;
    description?: string | null;
  }) => void;
  /**
   * Optional pending-state signal — forwarded to the planner's row tracker
   * so a concurrently-resolving poll doesn't clobber the freshly-attached
   * reference (same contract as InspirationPickerPanel#onPendingChange).
   */
  readonly onPendingChange?: (postId: string, pending: boolean) => void;
  /** Compact spacing for tight containers (the picker panel). */
  readonly compact?: boolean;
}

export function ReferenceFromUrlInput({
  postId,
  onAttached,
  onPendingChange,
  compact = false,
}: ReferenceFromUrlInputProps) {
  const [url, setUrl] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Synchronous lock — state updates are async, so two fast clicks / Enter
  // presses could both pass a `if (pending)` guard. The ref closes that
  // window the same way InspirationPickerPanel does for its picker.
  const pendingRef = useRef(false);

  const submit = useCallback(async () => {
    const trimmed = url.trim();
    if (!trimmed) {
      setError("Paste a TikTok, Instagram, or YouTube link.");
      return;
    }
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    onPendingChange?.(postId, true);
    try {
      const res = await fetch(
        `/api/posts/${postId}/reference-video/from-url`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: trimmed }),
        },
      );
      if (!res.ok) {
        let msg = "Couldn't add that link.";
        try {
          const body = (await res.json()) as { error?: string };
          if (body?.error) msg = body.error;
        } catch {
          /* non-JSON body — keep default */
        }
        if (res.status === 403) {
          msg = "Reference videos are a Pro feature. Upgrade to enable.";
        }
        setError(msg);
        return;
      }
      const body = (await res.json()) as {
        referenceVideoType?: ReferenceVideoType | null;
        referenceVideoId?: string | null;
        referenceVideoSnapshot?: unknown;
        script?: string | null;
        description?: string | null;
      };
      if (!body.referenceVideoType || !body.referenceVideoId) {
        setError("Server returned an incomplete reference. Try again.");
        return;
      }
      onAttached({
        type: body.referenceVideoType,
        referenceVideoId: body.referenceVideoId,
        snapshot: decodeSnapshot(body.referenceVideoSnapshot),
        script: body.script,
        description: body.description,
      });
      setUrl("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error adding link.",
      );
    } finally {
      pendingRef.current = false;
      setPending(false);
      onPendingChange?.(postId, false);
    }
  }, [url, postId, onAttached, onPendingChange]);

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"}>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Link2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-dim pointer-events-none" />
          <input
            type="url"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              // Enter submits without bubbling to any wrapping <form>.
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="Paste a TikTok / Instagram / YouTube link"
            aria-label="Paste a reference video link"
            disabled={pending}
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-[var(--surface-secondary)] border border-themed text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] disabled:opacity-60"
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => void submit()}
          isLoading={pending}
          disabled={pending || !url.trim()}
        >
          {pending ? "Adding…" : "Add"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {error}
        </p>
      )}
    </div>
  );
}
