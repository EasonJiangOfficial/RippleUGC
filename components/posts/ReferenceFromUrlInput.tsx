"use client";

/**
 * ReferenceFromUrlInput — paste a TikTok / Instagram / YouTube link as a
 * reference video. It has exactly one home: the paste row of
 * `InspirationPickerPanel`, which every reference-attach surface opens.
 *
 * Two modes, matching the picker's:
 *
 *   * ATTACH (`postId`) — POSTs the URL to
 *     /api/posts/[id]/reference-video/from-url, which reuses an existing
 *     library row or scrapes the video inline. On success the parent gets the
 *     attached reference via `onAttached`; on failure the server's message is
 *     shown inline.
 *   * PICK-ONLY (`onPickOnly`) — no post exists yet (the /editing single and
 *     batch flows, the composer's batch rail). Makes NO request: it hands back
 *     a `{kind: "from-url"}` PendingReference and the caller replays the same
 *     POST once its row exists, through the same route and the same gate.
 *
 * Both modes run `parseVideoUrl` first — the parser the route itself runs — so
 * a link the route would refuse is refused here without a request.
 */
import React, { useCallback, useRef, useState } from "react";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  type ReferenceVideoSnapshot,
  type ReferenceVideoType,
  decodeSnapshot,
} from "@/lib/planner/reference-video";
import { parseVideoUrl } from "@/lib/scrape/parse-video-url";
import type { PendingReference } from "@/components/posts/InspirationPickerPanel";

/** Shown for an empty or unrecognised link, in both modes. */
export const UNRECOGNISED_LINK_COPY =
  "Paste a TikTok, Instagram, or YouTube link.";

/** Attach mode: the link is scraped onto an existing post. */
interface AttachModeProps {
  /** Saved post / draft id to attach the reference to. */
  readonly postId: string;
  readonly onPickOnly?: undefined;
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

/** Pick-only mode: no post yet, so the link is handed back for replay. */
interface PickOnlyModeProps {
  readonly postId?: null;
  readonly onPickOnly: (picked: PendingReference) => void;
  readonly onAttached?: undefined;
  readonly onPendingChange?: undefined;
  readonly compact?: boolean;
}

export type ReferenceFromUrlInputProps = AttachModeProps | PickOnlyModeProps;

export function ReferenceFromUrlInput({
  postId,
  onAttached,
  onPendingChange,
  onPickOnly,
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
    const parsed = parseVideoUrl(trimmed);
    if (!parsed) {
      setError(UNRECOGNISED_LINK_COPY);
      return;
    }
    if (pendingRef.current) return;

    // ⛳ PICK-ONLY: nothing to scrape onto yet. Hand back exactly what the
    // attach route would have been sent; the caller replays it against the row
    // it creates (see PendingReference). No request here.
    if (onPickOnly || !postId || !onAttached) {
      onPickOnly?.({
        kind: "from-url",
        url: trimmed,
        snapshot: {
          title: null,
          thumbnailUrl: null,
          videoUrl: null,
          postUrl: trimmed,
          platform: parsed.platform,
          createdAt: new Date().toISOString(),
        },
      });
      setUrl("");
      return;
    }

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
  }, [url, postId, onAttached, onPendingChange, onPickOnly]);

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"}>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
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
            placeholder="Paste a video link"
            aria-label="Paste a reference video link"
            aria-invalid={error ? true : undefined}
            disabled={pending}
            className="h-9 w-full pl-9 pr-3 rounded-xl [@media(pointer:coarse)]:min-h-11 bg-[var(--surface-secondary)] border border-themed text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] disabled:opacity-60"
          />
        </div>
        <Button
          type="button"
          size="md"
          variant="secondary"
          onClick={() => void submit()}
          // Visible "Add link", not "Add": the deal tab also carries the
          // add-account form's "+ Add" a row below, and two identical labels
          // read as one action, by eye and by screen reader.
          isLoading={pending}
          disabled={pending || !url.trim()}
          className="shrink-0 whitespace-nowrap"
        >
          {pending ? "Adding…" : "Add link"}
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
