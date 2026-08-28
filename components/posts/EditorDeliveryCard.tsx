"use client";

/**
 * "Your editor sent the finished video back."
 *
 * Owner, 2026-08-18: *"when the editor gets done and attaches it on their end
 * it should show up on the creator's end"*. Before this the editor's Finish
 * moved the row to Feedback and attached nothing, so the only way a cut ever
 * reached a creator was out of band.
 *
 * ── Why there is a button and not an automatic swap ───────────────────────
 * The delivery lands on `ScheduledPost.editedVideoId`, NOT on `videoId`.
 * `videoId` is what the publish path posts. Silently repointing it would
 * change what goes live with nobody in the loop, and would drop the creator's
 * own footage link. So the creator watches the cut and presses once; that
 * press is the ordinary `PATCH /api/posts/[id] { videoId }` every other attach
 * already uses. Nothing new happens on the publish path.
 *
 * Renders nothing when no cut has been delivered, and collapses to a plain
 * "in use" line once the delivered cut IS the post's video.
 *
 * ── Why "Keep my original" is CONDITIONAL ─────────────────────────────────
 * While a delivered cut is not the post's video the publish path HOLDS the row
 * (lib/posts/editor-hold.ts) — otherwise the scheduled slot would publish the
 * raw clips and leave the finished cut unused. A hold needs an exit for the
 * creator who decided to publish the footage they filmed, so "Keep my original"
 * clears `editedVideoId` (`PATCH { editedVideoId: null }`) and releases it.
 *
 * ⚠️ THAT EXIT ONLY EXISTS WHEN THERE IS AN ORIGINAL. Owner, 2026-08-28:
 * *"why is 'Keep Original' a thing? There is no 'Keep Original'"* — and on the
 * rail they were looking at they are right. A post that reached an editor by
 * SENDING RAW CLIPS has `videoId === null`: there is no cut of the creator's to
 * fall back to, so the button offered a choice that does not exist and, pressed,
 * would have released the hold onto a post with NOTHING to publish.
 *
 * It is gated on `currentVideoId`, not deleted, because on the OTHER rail it is
 * still coherent: a creator who uploaded their own video and then handed it to a
 * named editor does have an original, and taking the button away there would
 * strand them on a held post with no way to publish what they filmed.
 *
 * ── … and now THREE, because "no" had no button ────────────────────────────
 * `REQUEST_REVISION` has been a valid FootageAction with a full server
 * transition since lib/footage/workflow.ts was written, and NO .tsx file ever
 * sent it. A creator who disliked the cut could accept it or discard it, and
 * nothing else; only a VA could send work back. It sits HERE, beside the others,
 * so accept / send back / keep-mine read as one decision instead of three
 * controls in three places. It is also the exit that is ALWAYS available: on the
 * raw-clips rail, "Use this video" and "Request changes" are the whole decision.
 *
 * ── … and the REST of the round, which had nowhere to be shown ─────────────
 * `editedVideoId` is ONE video. An editor who sends back a cut, a thumbnail
 * and an alternate version delivered three files and the creator saw one, and
 * the next round overwrote the column so round 1 stopped being reachable at
 * all. `GET /api/posts/[id]/deliveries` lists every file of every round; they
 * render below the cut as DOWNLOADS ONLY.
 *
 * That list changes NOTHING about acceptance. Downloading a file is not
 * choosing it: the one press that repoints `videoId` is still "Use this
 * video", and `lib/posts/editor-hold.ts` still reads exactly the two columns
 * it always did. The route is read-only for the same reason.
 */
import { useEffect, useState } from "react";
import { Check, Download, Scissors } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { formatBytes } from "@/lib/editing/edit-assets";

/** One row of `GET /api/posts/[id]/deliveries`. */
interface DeliveredFile {
  readonly id: string;
  readonly revisionNumber: number;
  readonly videoId: string | null;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly downloadUrl: string | null;
}

export function EditorDeliveryCard({
  postId,
  editedVideo,
  editedVideoUrl,
  currentVideoId,
  onUsed,
  onDismissed,
  onRevisionRequested,
}: {
  readonly postId: string;
  readonly editedVideo: { id: string; filename: string } | null | undefined;
  readonly editedVideoUrl: string | null | undefined;
  /** The post's current `videoId` — what would actually publish today. */
  readonly currentVideoId: string | null | undefined;
  readonly onUsed?: (videoId: string) => void;
  /** Fired after "Keep my original" clears the delivered cut. */
  readonly onDismissed?: () => void;
  /** Fired after "Request changes" moves the post back to EDITING. */
  readonly onRevisionRequested?: () => void;
}) {
  const toast = useToast();
  const [saving, setSaving] = useState<"use" | "keep" | "revise" | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [sentBack, setSentBack] = useState(false);
  const [files, setFiles] = useState<readonly DeliveredFile[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/posts/${postId}/deliveries`);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { deliveries?: DeliveredFile[] };
        if (!cancelled) setFiles(data.deliveries ?? []);
      } catch {
        // A refusal and an empty round look the same here, and that is right:
        // the cut above is unaffected either way.
        if (!cancelled) setFiles([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [postId]);

  // The cut itself is already rendered above with its own player, so it is not
  // repeated in the file list.
  const extras = files.filter((f) => f.videoId !== editedVideo?.id);

  // An editor CAN finish a round with extra files and no cut on
  // `editedVideoId` (Finish carries the video id only when they uploaded one
  // through the board). Rendering null on `!editedVideo` alone hid those files
  // completely, which is the same "delivered but invisible" bug one step over.
  if (!editedVideo && extras.length === 0) return null;
  const inUse = Boolean(editedVideo) && currentVideoId === editedVideo?.id;
  // There is only an "original" to keep when the post already points at a video
  // of the creator's own. Raw-clips hand-offs have none — see the header.
  const hasOriginal = Boolean(currentVideoId);

  const patch = async (
    which: "use" | "keep" | "revise",
    body: Record<string, unknown>,
    ok: string,
    fail: string,
  ) => {
    if (saving) return;
    setSaving(which);
    try {
      const res = await fetch(`/api/posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(typeof payload.error === "string" ? payload.error : fail);
        return;
      }
      if (which === "use") onUsed?.(editedVideo!.id);
      else if (which === "revise") {
        setSentBack(true);
        setNoteOpen(false);
        onRevisionRequested?.();
      } else onDismissed?.();
      toast.success(ok);
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setSaving(null);
    }
  };

  const use = () => {
    if (!editedVideo) return;
    return patch(
      "use",
      { videoId: editedVideo.id },
      "The edited video is now the one this post publishes.",
      "Couldn't use the delivered video.",
    );
  };

  const keepOriginal = () =>
    patch(
      "keep",
      { editedVideoId: null },
      "This post will publish the video you filmed.",
      "Couldn't keep your original video.",
    );

  // The note is optional: a creator who just wants another pass should not be
  // blocked by a required field. When it is empty the key is omitted entirely
  // so the editor's notification keeps its generic wording.
  const requestChanges = () =>
    patch(
      "revise",
      {
        footageAction: "REQUEST_REVISION",
        ...(note.trim() ? { revisionNote: note.trim() } : {}),
      },
      "Sent back to your editor.",
      "Couldn't send this back for changes.",
    );

  return (
    <section
      data-testid="editor-delivery-card"
      className="mt-3 rounded-md border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] p-3"
      style={{
        backgroundColor:
          "color-mix(in srgb, var(--color-success, #10b981) 8%, transparent)",
      }}
    >
      <h3 className="flex items-center gap-2 text-[13px] font-medium text-themed">
        <Scissors className="h-4 w-4 text-[var(--color-success)]" />
        {editedVideo
          ? "Your editor sent the finished video"
          : "Your editor sent files back"}
      </h3>
      {editedVideo ? (
        <p className="mt-0.5 text-xs text-themed-dim">{editedVideo.filename}</p>
      ) : null}

      {editedVideoUrl && (
        <video
          data-testid="editor-delivery-preview"
          src={editedVideoUrl}
          controls
          playsInline
          className="mt-3 w-full max-w-[220px] rounded-xl bg-[var(--loud)]"
        />
      )}

      {extras.length > 0 ? (
        <div className="mt-3" data-testid="editor-delivery-files">
          <p className="text-xs font-medium text-themed">
            {editedVideo ? "Also delivered" : "Delivered"}
          </p>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {extras.map((file) => (
              <li
                key={file.id}
                data-testid="editor-delivery-file-row"
                className="flex items-center gap-2.5 rounded-lg border border-themed px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-themed">
                    {file.filename}
                  </p>
                  <p className="text-[11px] text-themed-dim">
                    Round {file.revisionNumber + 1} ·{" "}
                    {formatBytes(file.sizeBytes)}
                  </p>
                </div>
                {file.downloadUrl ? (
                  <a
                    href={file.downloadUrl}
                    download={file.filename}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="editor-delivery-file-download"
                    aria-label={`Download ${file.filename}`}
                    className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-themed px-2 text-[11px] font-medium text-themed hover:text-[var(--color-success)]"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />
                    Download
                  </a>
                ) : (
                  <span className="text-[11px] text-themed-dim">
                    Link unavailable
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {sentBack ? (
        <p
          data-testid="editor-delivery-sent-back"
          className="mt-3 text-xs text-themed-dim"
        >
          Sent back to your editor for changes. The finished video comes back
          onto this post.
        </p>
      ) : inUse ? (
        <p
          data-testid="editor-delivery-in-use"
          className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-success)]"
        >
          <Check className="h-3.5 w-3.5" aria-hidden />
          This is the video the post publishes.
        </p>
      ) : editedVideo ? (
        <>
          <p
            data-testid="editor-delivery-hold-notice"
            className="mt-3 text-xs text-themed-dim"
          >
            {hasOriginal
              ? "This post will not publish until you choose. Pick the edited video, or keep the one you filmed."
              : "This post will not publish until you use this video or send it back for changes."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              isLoading={saving === "use"}
              disabled={saving !== null}
              onClick={() => void use()}
              data-testid="editor-delivery-use"
            >
              Use this video
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving !== null}
              onClick={() => setNoteOpen((open) => !open)}
              data-testid="editor-delivery-request-changes"
            >
              Request changes
            </Button>
            {hasOriginal ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                isLoading={saving === "keep"}
                disabled={saving !== null}
                onClick={() => void keepOriginal()}
                data-testid="editor-delivery-keep-original"
              >
                Keep my original
              </Button>
            ) : null}
          </div>
          {noteOpen ? (
            <div className="mt-3 flex flex-col gap-2">
              <label
                htmlFor={`revision-note-${postId}`}
                className="text-xs text-themed-dim"
              >
                What should change? Your editor sees this with the request.
              </label>
              <textarea
                id={`revision-note-${postId}`}
                data-testid="editor-delivery-revision-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                maxLength={1000}
                placeholder="Cut the first 2 seconds, and use the second take of the hook."
                className="w-full rounded-xl border border-themed bg-transparent px-3 py-2 text-xs text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-success)_40%,transparent)]"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  isLoading={saving === "revise"}
                  disabled={saving !== null}
                  onClick={() => void requestChanges()}
                  data-testid="editor-delivery-send-revision"
                >
                  Send back for changes
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={saving !== null}
                  onClick={() => setNoteOpen(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
