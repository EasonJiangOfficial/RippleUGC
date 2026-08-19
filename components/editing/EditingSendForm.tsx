"use client";

/**
 * EditingSendForm - "upload clips... and send to editor", the owner's ask,
 * standing on its own rather than hanging off a planner row.
 *
 * Ported from V2's `AutoEditSendForms`, cut back hard. What changed and why:
 *
 * ═══ ONE FORM, NOT SINGLE + BULK ═══════════════════════════════════════════
 * V2's bulk tab posted N videos to `POST /api/posts/batch-plan`, which minted
 * a shared `EditRequest.batchGroupId` per call. Neither the route nor the
 * column exists on main (the schema port dropped `batchGroupId` deliberately),
 * so a bulk tab here would be a UI for a wire format nobody implements. One
 * form takes many clips for one video, which is the shape the schema does
 * carry: one `EditRequest`, many `EditRequestAsset` rows. Add the bulk tab
 * back when a batch route exists to receive it.
 *
 * ═══ REUSE, NOT A THIRD UPLOADER ═══════════════════════════════════════════
 * Clips are staged through `uploadVideoFile` (lib/upload/video-upload.ts) -
 * THE client uploader this repo has, presign or multipart by size, with real
 * byte progress and real cancellation. V2's `stageIngredientFiles` does not
 * exist on main and is not worth a second handshake: `uploadVideoFile` returns
 * a `Video` row id, and the API unit maps ids to `EditRequestAsset.storagePath`
 * server-side. The client never invents a storage key.
 *
 * ═══ ALSO CUT ══════════════════════════════════════════════════════════════
 * `ComposerAssetsStep`, the auto-edit on/off switch (main's real toggle is
 * `User.autoEditingEnabled`, on the settings page, and it gates this whole
 * route), and `PlanRefusalNotice` (there is no plan gate here - access is the
 * server guard in app/editing/require-assigned-editor.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Trash2, UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { sendEditingRequest } from "@/components/editing/editing-api";
import {
  isUploadCancelled,
  uploadVideoFile,
} from "@/lib/upload/video-upload";
import {
  ALLOWED_VIDEO_MIME,
  MAX_VIDEO_SIZE_BYTES,
  MAX_VIDEO_SIZE_LABEL,
  isAllowedVideoMime,
} from "@/lib/videos/upload-limits";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";

/**
 * Matches `EditRequestAsset` rows per request. A cap the creator can see beats
 * a 400 from the server after a ten-minute upload.
 */
export const MAX_CLIPS_PER_REQUEST = 10;

const ACCEPT_ATTRIBUTE = ALLOWED_VIDEO_MIME.join(",");

interface StagedClip {
  readonly videoId: string;
  readonly filename: string;
}

/** A pasted link the server can resolve. The server re-validates it. */
function looksLikeUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function EditingSendForm({
  canMutate,
  onSent,
}: {
  /** FALSE while a leader views this account: every non-GET is refused. */
  readonly canMutate: boolean;
  readonly onSent: () => void;
}) {
  const toast = useToast();
  const [referenceUrl, setReferenceUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [clips, setClips] = useState<StagedClip[]>([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * THE DAILY CAP, SHOWN BEFORE ANY FILE IS PICKED.
   *
   * `/editing` is gated on having an assigned editor, NOT on a plan, so a FREE
   * creator reaches this form. Every clip still goes through
   * `POST /api/videos/presign`, which refuses with a 429 once `canUploadVideo`
   * (which IS `canCreatePost`: 3 Free / 10 Pro / 25 Max posts a day) is
   * exhausted. Without this the creator sees a ten-clip dropzone, picks files,
   * waits, and gets a bare "did not upload" with no reason and nothing to do
   * about it. `uploads` on GET /api/user/plan is the same pair of numbers the
   * server gate reads.
   */
  const [uploadsUsed, setUploadsUsed] = useState<{
    today: number;
    limit: number;
  } | null>(null);
  /**
   * Minted once per attempt and reused across retries, so a double submit or a
   * retry after a timeout raises ONE job rather than two. Cleared on success.
   */
  const clientKeyRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refreshAllowance = useCallback(async () => {
    try {
      const res = await fetch("/api/user/plan", { cache: "no-store" });
      if (!res.ok) return;
      const body = await safeJson<{
        uploads?: { today?: number; limit?: number };
      }>(res);
      const today = body?.uploads?.today;
      const limit = body?.uploads?.limit;
      if (typeof today === "number" && typeof limit === "number") {
        setUploadsUsed({ today, limit });
      }
    } catch {
      // A missing allowance line is a worse page, not a broken one.
    }
  }, []);

  useEffect(() => {
    void refreshAllowance();
  }, [refreshAllowance]);

  // `Infinity` serialises to null through JSON, so an unlimited plan lands here
  // as a missing limit and correctly shows nothing.
  const capReached =
    uploadsUsed !== null && uploadsUsed.today >= uploadsUsed.limit;

  const hasReference = looksLikeUrl(referenceUrl);

  const handlePickFiles = useCallback(
    async (files: FileList | null) => {
      if (!files || files.length === 0) return;
      setError(null);

      const room = MAX_CLIPS_PER_REQUEST - clips.length;
      if (room <= 0) {
        setError(`That is the most clips one request can carry (${MAX_CLIPS_PER_REQUEST}).`);
        return;
      }
      const picked = Array.from(files).slice(0, room);

      setUploading(true);
      try {
        for (const file of picked) {
          if (!isAllowedVideoMime(file.type)) {
            setError(`${file.name} is not a video format we can take.`);
            continue;
          }
          if (file.size > MAX_VIDEO_SIZE_BYTES) {
            setError(`${file.name} is over the ${MAX_VIDEO_SIZE_LABEL} limit.`);
            continue;
          }
          setProgress(0);
          try {
            const { videoId } = await uploadVideoFile(file, {
              onProgress: setProgress,
            });
            setClips((prev) => [...prev, { videoId, filename: file.name }]);
          } catch (err) {
            // A cancel is a user action, not a failure.
            if (isUploadCancelled(err)) return;
            // SAY WHY. The upload routes answer with a real sentence — the
            // plan cap ("Daily post limit reached (3/3). Try again
            // tomorrow."), the format refusal, the size refusal — and
            // `uploadVideoFile` rethrows it verbatim. Swallowing it for a
            // generic "try it again" told a creator to retry something that
            // could not succeed until tomorrow.
            const why =
              err instanceof Error && err.message.trim()
                ? err.message.trim()
                : "Try it again.";
            setError(`${file.name} did not upload. ${why}`);
            // A cap refusal applies to every remaining file too.
            void refreshAllowance();
          }
        }
        if (picked.length < files.length) {
          setError(
            `Only the first ${MAX_CLIPS_PER_REQUEST} clips were added. Send the rest as a second request.`,
          );
        }
      } finally {
        setUploading(false);
        setProgress(0);
        // Same file picked twice in a row still fires a change event.
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [clips.length, refreshAllowance],
  );

  const handleSubmit = useCallback(async () => {
    if (submitting) return;
    if (!hasReference) {
      setError("Paste a link to the video you want your editor to aim for.");
      return;
    }
    if (clips.length === 0) {
      setError("Add at least one clip for your editor to work from.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (!clientKeyRef.current) {
        clientKeyRef.current = crypto.randomUUID();
      }
      const result = await sendEditingRequest({
        referenceUrl: referenceUrl.trim(),
        notes: notes.trim() || null,
        videoIds: clips.map((c) => c.videoId),
        clientKey: clientKeyRef.current,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setClips([]);
      setNotes("");
      setReferenceUrl("");
      clientKeyRef.current = null;
      toast.success("Your clips are with your editor.");
      onSent();
    } finally {
      setSubmitting(false);
    }
  }, [clips, hasReference, notes, onSent, referenceUrl, submitting, toast]);

  if (!canMutate) {
    return (
      <div
        className="rounded-xl border border-themed p-6 text-sm text-themed-muted"
        data-testid="editing-send-readonly"
      >
        You are viewing this account, so you cannot send anything to an editor
        from here.
      </div>
    );
  }

  const busy = uploading || submitting;

  return (
    <div className="space-y-5" data-testid="editing-send-form">
      <div className="space-y-1.5">
        <label
          htmlFor="editing-reference-url"
          className="block text-xs font-medium text-themed-muted"
        >
          Reference video link
        </label>
        <input
          id="editing-reference-url"
          type="url"
          value={referenceUrl}
          onChange={(e) => setReferenceUrl(e.target.value)}
          placeholder="https://"
          className="w-full rounded-xl border border-themed bg-transparent px-4 py-3 text-sm text-themed placeholder:text-themed-dim"
          data-testid="editing-reference-url"
        />
        <p className="text-xs text-themed-dim">
          What your editor should aim for: a trend, one of your past posts,
          anything with a link.
        </p>
      </div>

      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-themed-muted">
          Raw clips
        </span>
        <label
          htmlFor="editing-clip-input"
          className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-themed px-4 py-8 text-center hover:bg-[var(--surface-hover)]"
          data-testid="editing-clip-dropzone"
        >
          <UploadCloud className="h-6 w-6 text-themed-dim" aria-hidden="true" />
          <span className="text-sm text-themed">
            Click to add clips
          </span>
          <span className="text-xs text-themed-dim">
            Up to {MAX_CLIPS_PER_REQUEST} clips, {MAX_VIDEO_SIZE_LABEL} each.
          </span>
          {uploadsUsed !== null && (
            <span
              className={
                capReached
                  ? "text-xs text-[var(--color-danger)]"
                  : "text-xs text-themed-dim"
              }
              data-testid="editing-upload-allowance"
            >
              {capReached
                ? `Your plan allows ${uploadsUsed.limit} uploads a day and you have used all ${uploadsUsed.limit} today. Uploads start again tomorrow, or upgrade your plan.`
                : `Your plan allows ${uploadsUsed.limit} uploads a day. You have used ${uploadsUsed.today} today.`}
            </span>
          )}
        </label>
        <input
          ref={fileInputRef}
          id="editing-clip-input"
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          className="sr-only"
          disabled={busy || capReached}
          onChange={(e) => void handlePickFiles(e.target.files)}
          data-testid="editing-clip-input"
        />

        {uploading && (
          <p
            className="text-xs tabular-nums text-themed-muted"
            data-testid="editing-upload-progress"
          >
            Uploading {progress}%
          </p>
        )}

        {clips.length > 0 && (
          <ul className="space-y-1.5 pt-1" data-testid="editing-staged-clips">
            {clips.map((clip) => (
              <li
                key={clip.videoId}
                className="flex items-center justify-between gap-3 rounded-lg border border-themed px-3 py-2"
              >
                <span className="min-w-0 truncate text-xs text-themed">
                  {clip.filename}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${clip.filename}`}
                  disabled={busy}
                  onClick={() =>
                    setClips((prev) =>
                      prev.filter((c) => c.videoId !== clip.videoId),
                    )
                  }
                  className="shrink-0 text-themed-dim hover:text-[var(--color-danger)] disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="editing-notes"
          className="block text-xs font-medium text-themed-muted"
        >
          Brief for your editor
        </label>
        <textarea
          id="editing-notes"
          rows={4}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Hook first, keep it under 30 seconds, captions on."
          className="w-full rounded-xl border border-themed bg-transparent px-4 py-3 text-sm text-themed placeholder:text-themed-dim"
          data-testid="editing-notes"
        />
      </div>

      {error && (
        <p className="text-sm text-[var(--color-danger)]" data-testid="editing-send-error">
          {error}
        </p>
      )}

      <Button
        size="sm"
        onClick={() => void handleSubmit()}
        isLoading={submitting}
        disabled={busy || clips.length === 0 || !hasReference}
        data-testid="editing-send-submit"
      >
        Send to your editor
      </Button>
    </div>
  );
}
