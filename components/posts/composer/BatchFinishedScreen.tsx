"use client";

/**
 * BatchFinishedScreen — the Plan flow's SECOND material step: the cuts that are
 * already done.
 *
 * Owner, 2026-08-23: *"Also have two separate steps for uploading clips for
 * sending to the editor for the video and then also a final video upload. They
 * should not be a part of the same step. Both of them should be there though
 * and both of them should be optional. In the planning flow"*.
 *
 * ── Why this is a screen of SLOTS, not a tray of files ──────────────────────
 * `BatchSourceScreen` next door stages files and each file BECOMES a video.
 * That model cannot express the mix the owner asked for — one video with raw
 * clips, one with a finished cut, one with nothing — because it makes the
 * videos out of the files.
 *
 * Here the videos already exist. They came from the count screen ("How many are
 * you planning?"), which is the whole reason both material steps can be
 * skipped: the videos do not depend on an upload, so walking past this screen
 * with nothing added still plans every video that was asked for.
 *
 * So this screen attaches AT MOST ONE finished cut to a video that is already
 * there, and taking one out leaves the video standing. It is deliberately NOT
 * `BatchSourceScreen` with inverted props: that component has another live
 * caller whose files really do make its rows, and twisting one component to
 * mean the opposite thing in two places is how both end up wrong.
 *
 * ⚠️ NOTHING LEAVES THE BROWSER HERE. Files wait as `File` objects and Drive
 * picks wait as ids until the batch has cleared its gate, exactly as the clips
 * step does. A refused batch costs zero uploads.
 *
 * ⚠️ Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently. Every
 * translucent fill below is `color-mix(in srgb, …)`.
 */
import { useRef } from "react";
import { AlertCircle, FolderSearch, Plus, Trash2, UploadCloud, X } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { BatchSource } from "@/lib/planner/batch-plan";

/** One finished cut waiting to be attached to a planned video. */
export interface FinishedPick {
  readonly source: BatchSource;
  readonly filename: string;
  readonly file?: File;
  readonly driveFileId?: string;
}

export interface BatchFinishedScreenProps {
  /**
   * The planned videos, in order. Owned by the composer and SHARED with the
   * clips step: both material steps address the same videos, which is what
   * lets one carry raw footage while the next carries a finished cut.
   */
  readonly videos: ReadonlyArray<{ readonly id: string }>;
  /** Which planned videos already carry a cut, keyed by video id. */
  readonly finished: Readonly<Record<string, FinishedPick>>;
  readonly source: BatchSource;
  readonly onSource: (s: BatchSource) => void;
  /** Fills the empty videos in order, and plans more if there are extra files. */
  readonly onAddFiles: (files: FileList | null) => void;
  /** Takes the cut off this video. The video itself stays planned. */
  readonly onClear: (videoId: string) => void;
  /**
   * Takes the whole planned video off the batch.
   *
   * ⛳ NEEDED HERE BECAUSE THIS IS THE ONLY PER-VIDEO LIST A CREATOR WITH NO
   * EDITOR SEES. The organiser has its own delete, but that step does not
   * exist for them, so without this the count screen's answer would be
   * one-way: they could add videos and never take one back off.
   *
   * Never down to zero — the caller refuses the last one, for the same reason
   * the organiser does: an empty board is a batch of nothing.
   */
  readonly onRemoveVideo: (videoId: string) => void;
  readonly canRemoveVideo: boolean;
  /** Plans one more video. The same control the clips step offers. */
  readonly onNewVideo: () => void;
  readonly canAddVideo: boolean;
  readonly folderUrl: string;
  readonly onFolderUrl: (v: string) => void;
  readonly scanning: boolean;
  readonly scanError: string;
  readonly onScan: () => void;
  /** Opens Accounts, where the WATCHED Drive folder actually lives. */
  readonly onOpenDriveAutoPost?: () => void;
  /**
   * ⛳ THE WHOLE BATCH, REFUSED AS ONE SENTENCE, next to the control it blocks.
   * Never a per-item error list.
   */
  readonly blocked: string | null;
}

export function BatchFinishedScreen({
  videos,
  finished,
  source,
  onSource,
  onAddFiles,
  onClear,
  onRemoveVideo,
  canRemoveVideo,
  onNewVideo,
  canAddVideo,
  folderUrl,
  onFolderUrl,
  scanning,
  scanError,
  onScan,
  onOpenDriveAutoPost,
  blocked,
}: BatchFinishedScreenProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const withCut = videos.filter((v) => finished[v.id]).length;

  return (
    <div className="space-y-4" data-testid="batch-finished">
      {/* ⚠️ TWO PEERS, NOT A FLOW. Upload is first and is the default: a
          creator with files on their laptop must never have to touch Google. */}
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="tablist"
          aria-label="Where the finished videos come from"
          className="inline-flex rounded-xl border border-themed p-0.5"
        >
          {(
            [
              ["upload", "Upload files", UploadCloud],
              ["drive", "Scan folder once", FolderSearch],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              role="tab"
              data-testid={`batch-finished-tab-${value}`}
              aria-selected={source === value}
              onClick={() => onSource(value)}
              style={
                source === value
                  ? {
                      backgroundColor:
                        "color-mix(in srgb, var(--color-primary) 12%, transparent)",
                    }
                  : undefined
              }
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                source === value
                  ? "text-[var(--color-primary)]"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden />
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onNewVideo}
          disabled={!canAddVideo}
          data-testid="batch-finished-new-video"
          className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] hover:text-themed disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          New video
        </button>
      </div>

      {source === "upload" ? (
        <div>
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            multiple
            data-testid="batch-finished-file-input"
            className="hidden"
            onChange={(e) => {
              onAddFiles(e.target.files);
              // Lets a creator re-pick a file they just took out. This reset
              // EMPTIES the FileList in a real browser, so the handler above
              // must copy out of it first.
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className={`flex w-full items-center rounded-md border border-dashed border-themed transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] hover:bg-[var(--surface-hover)] ${
              withCut === 0
                ? "flex-col gap-1.5 px-4 py-6 text-center"
                : "min-h-11 gap-2 px-3 py-2 text-left"
            }`}
          >
            <UploadCloud
              className={`shrink-0 text-themed-muted ${withCut === 0 ? "h-5 w-5" : "h-4 w-4"}`}
              aria-hidden
            />
            <span className="text-[13px] font-medium text-themed">
              {withCut === 0 ? "Choose finished videos" : "Add more"}
            </span>
            {withCut === 0 && (
              <span className="text-[12px] text-themed-dim">
                They fill your planned videos in order. Skip this if none are
                ready.
              </span>
            )}
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input
              value={folderUrl}
              onChange={(e) => onFolderUrl(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/..."
              aria-label="Shared folder link"
            />
            <Button
              type="button"
              variant="secondary"
              onClick={onScan}
              disabled={scanning || !folderUrl.trim()}
              isLoading={scanning}
            >
              Scan
            </Button>
          </div>
          {scanError && (
            <p
              role="alert"
              data-testid="batch-finished-scan-error"
              className="flex items-start gap-1.5 text-xs text-[var(--color-danger)]"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {scanError}
            </p>
          )}
          <p className="text-xs text-themed-dim">
            This pulls the videos in once. It does not watch the folder. The
            folder has to be shared with &quot;Anyone with the link&quot;.
          </p>
          {onOpenDriveAutoPost ? (
            <button
              type="button"
              data-testid="batch-finished-drive-watch-cta"
              onClick={onOpenDriveAutoPost}
              className="text-xs text-[var(--color-primary)] underline-offset-2 hover:underline"
            >
              Set up a watched folder
            </button>
          ) : (
            <p className="text-xs text-themed-dim">
              To post automatically when you drop files in, use Accounts →
              Google Drive.
            </p>
          )}
        </div>
      )}

      {/* ── THE PLANNED VIDEOS ────────────────────────────────────────────
          Every one of them is listed whether or not it carries a cut, because
          the list IS the batch. A creator who adds nothing still sees the
          videos they asked for, which is what makes skipping this readable
          rather than alarming. */}
      <ul
        data-testid="batch-finished-list"
        className="max-h-64 overflow-y-auto rounded-md border border-themed sm:max-h-[26rem]"
      >
        {videos.map((video, i) => {
          const pick = finished[video.id];
          return (
            <li
              key={video.id}
              data-testid={`batch-finished-${video.id}`}
              className="flex items-center gap-2 border-b border-themed px-2.5 py-1.5 last:border-b-0"
            >
              <span className="w-6 shrink-0 text-xs tabular-nums text-themed-dim">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-themed">
                Video {i + 1}
                <span className="ml-2 text-themed-dim">
                  {pick ? pick.filename : "Nothing added yet"}
                </span>
              </span>
              {pick && (
                <button
                  type="button"
                  onClick={() => onClear(video.id)}
                  aria-label={`Take the video off Video ${i + 1}`}
                  className="shrink-0 rounded-md p-1.5 text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              {canRemoveVideo && (
                <button
                  type="button"
                  onClick={() => onRemoveVideo(video.id)}
                  aria-label={`Take video ${i + 1} off the plan`}
                  data-testid={`batch-finished-remove-${video.id}`}
                  className="shrink-0 rounded-md p-1.5 text-themed-dim transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] hover:text-[var(--color-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {/* ⛳ ONE SENTENCE FOR THE WHOLE BATCH, next to the control it blocks and
          never in a tooltip. */}
      {blocked && (
        <p
          role="status"
          data-testid="batch-finished-blocked"
          className="rounded-md border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] px-3 py-2 text-[12px] text-themed"
          style={{
            backgroundColor:
              "color-mix(in srgb, var(--color-warning) 10%, transparent)",
          }}
        >
          {blocked}
        </p>
      )}

      <p className="text-xs text-themed-dim">
        {withCut === 0
          ? `${videos.length} video${videos.length === 1 ? "" : "s"} planned. You can skip this and add the videos later.`
          : withCut === videos.length
            ? `All ${videos.length} have a video on them.`
            : `${withCut} of ${videos.length} have a video on them. The rest wait in your planner.`}
      </p>
    </div>
  );
}
