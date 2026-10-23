"use client";

/**
 * BatchSourceScreen — screen ① of the batch PLAN flow: where the clips are.
 *
 * Ported from V2's `components/posts/composer/BatchSourceScreen.tsx` (~267
 * lines). What changed on the way across, and why:
 *
 *   - V2's `heading` / `subtitle` PROPS are gone. They existed because V2 had
 *     two bulk flows sharing this screen (`BatchPlanPanel` and
 *     `BatchPostPanel`) and the only sentence they disagreed on was the
 *     subtitle. Main's Post batch has its own screen already
 *     (`BatchVideoQueue`, shipped in #1409), so there is one caller and a prop
 *     that always receives the same literal is a seam with nothing on the other
 *     side of it.
 *   - V2's design tokens (`text-control`, `--hairline`) DO NOT EXIST on main
 *     and compile to nothing. Replaced with main's (`text-xs`, `border-themed`),
 *     the same substitution `BatchOrganiseScreen` documents.
 *   - Every credit affordance. There are none in this loop: a planner row costs
 *     nothing, so there is no total to quote and no balance to show.
 *
 * ⛳ NEW HERE, AND IT IS THE POINT: `blocked`. The whole-batch refusal from
 * `evaluateBatchPlan` is rendered ON THIS SCREEN, next to a disabled Continue,
 * because this is where the fix is — take files out. V2 refused on its plan
 * screen, one screen too late: by then a creator who staged 51 had already been
 * told the batch was fine. Nothing uploads until Continue, so a refused batch
 * costs zero bytes.
 *
 * ⚠️ THE DRIVE TAB IS A ONE-TIME SCAN, NOT THE WATCHED FOLDER. The wording says
 * "once" on purpose: the real watcher lives in Accounts → Google Drive, and a
 * tab labelled "Google Drive folder" sent creators hunting for it here.
 *
 * ⚠️ Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently. Every
 * translucent fill below is `color-mix(in srgb, …)`.
 */
import { useRef } from "react";
import { AlertCircle, FolderSearch, Plus, Trash2, UploadCloud } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { MAX_BATCH_ITEMS, type BatchSource } from "@/lib/planner/batch-plan";

/**
 * One clip the creator has staged but not yet committed.
 *
 * `ref` is the stable per-item key: it is minted here, survives every retry,
 * and is what `(userId, flow, batchRunId, ref)` is keyed on server-side. It
 * must NEVER be re-minted for a file that is already staged.
 */
export interface StagedItem {
  readonly ref: string;
  /**
   * ⛳ ABSENT MEANS "A ROW WITH NOTHING ATTACHED YET", AND THAT IS A REAL ITEM.
   *
   * Owner, 2026-08-23: *"for batching flow dont make the person uplaod a videos
   * or a video"*. The organiser board answers that with its "New video" button;
   * this tray had no equivalent, so on the auto-editing-OFF branch a video was
   * still mandatory — and that branch is the ONLY one a creator with no editor
   * assigned ever sees, so for them the step was not optional at all.
   *
   * An item with no source uploads nothing, imports nothing, and costs no day
   * cap. `runPlanItem` already guards every upload on this field, so the row it
   * creates is exactly the empty planner row `POST /api/posts/batch-plan` makes
   * from an item with no `videoId`.
   */
  readonly source?: BatchSource;
  /** Empty for a row with nothing attached. Never rendered raw — see the list. */
  readonly filename: string;
  readonly file?: File;
  readonly driveFileId?: string;
}

/**
 * What one staged item is called on screen. Numbered from 1.
 *
 * ⚠️ "Video", NOT "Row" — owner, 2026-08-23: *"you use the language 'new row'
 * but no one knows what a row is"*. A creator has videos they are planning.
 * The TYPE and the variables keep saying `row` where that is what the code
 * means; only the words a creator reads changed.
 */
export const stagedItemLabel = (item: StagedItem, index: number): string =>
  item.filename.trim() || `Video ${index + 1}`;

let refSeq = 0;
/** A fresh staged-item key. Unique across drops within one session. */
export const nextStagedRef = () =>
  `batch-${Date.now().toString(36)}-${(refSeq += 1)}`;

export interface BatchSourceScreenProps {
  readonly source: BatchSource;
  readonly onSource: (s: BatchSource) => void;
  readonly items: readonly StagedItem[];
  readonly onAddFiles: (files: FileList | null) => void;
  /**
   * Plans one more video with nothing attached, to fill in later. See
   * `StagedItem.source`.
   *
   * ⛳ OPTIONAL, AND ITS ABSENCE IS MEANINGFUL — the same rule as `onNext`
   * below. A caller that cannot carry an item without a video (the ask-proposal
   * panel, whose whole input is a set of files) simply does not pass it, and
   * the control is not rendered rather than rendered dead.
   */
  readonly onAddEmptyRow?: () => void;
  readonly onRemove: (ref: string) => void;
  readonly folderUrl: string;
  readonly onFolderUrl: (v: string) => void;
  readonly scanning: boolean;
  readonly scanError: string;
  readonly onScan: () => void;
  /**
   * The screen's OWN Continue.
   *
   * ⛳ OPTIONAL SINCE 2026-08-23, and its absence is meaningful: it is the one
   * signal that says "I am a step BODY, not a screen".
   *
   * This screen is now also the auto-editing-OFF half of the merged batch
   * material step in `NewVideoComposer`, where the composer already prints the
   * step's own heading and drives it with its own Back / Continue. So when
   * `onNext` is absent this component renders NEITHER its footer button NOR its
   * own header — one navigation control and one heading, never two of either.
   * That is the same rule `BatchOrganiseScreen` documents next door.
   *
   * Pass it in a standalone panel; omit it as a step body.
   */
  readonly onNext?: () => void;
  /**
   * ⛳ THE WHOLE BATCH, REFUSED AS ONE SENTENCE, BEFORE A SINGLE BYTE MOVES.
   * `evaluateBatchPlan` returns exactly one reason; this renders exactly that.
   * Never a per-item error list.
   */
  readonly blocked: string | null;
  /** Opens Accounts, where the watched Drive folder actually lives. */
  readonly onOpenDriveAutoPost?: () => void;
  /**
   * Standalone header override. The plan flow's wording is the DEFAULT, so the
   * common caller passes nothing. `BatchPostPanel` is the second caller and its
   * batch is finished cuts going OUT, not clips being planned — one flow's
   * sentence would be false in the other. Only read when `onNext` is present;
   * as a step body the composer prints the heading itself.
   */
  readonly heading?: string;
  readonly subtitle?: string;
}

export function BatchSourceScreen({
  source,
  onSource,
  items,
  onAddFiles,
  onAddEmptyRow,
  onRemove,
  folderUrl,
  onFolderUrl,
  scanning,
  scanError,
  onScan,
  onNext,
  blocked,
  onOpenDriveAutoPost,
  heading = "Add the videos you want to plan",
  subtitle = "Each one becomes its own planner row. You write the caption and pick the accounts on the row afterwards.",
}: BatchSourceScreenProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  /**
   * ⚠️ THE DROP ZONE ASKS ABOUT VIDEOS, NOT ROWS. Keyed on `items.length` it
   * collapsed to "Add more videos" as soon as a row with nothing attached was
   * made, offering to add MORE of something none had been added of.
   */
  const videoCount = items.filter((it) => it.source).length;

  return (
    <div className="space-y-5" data-testid="batch-source">
      {/* ⚠️ SUPPRESSED AS A STEP BODY — see `onNext`. Embedded, the composer
          has already written this step's title and hint one element up, and
          printing them again gave the merged material step the SAME sentence
          twice. The subtitle is also only true standalone: inside the merged
          flow the caption and the accounts are collected on their own steps
          two screens later, not "on the row afterwards". */}
      {onNext && (
        <div>
          <h2 className="text-base font-semibold text-themed">{heading}</h2>
          <p className="mt-1 text-sm text-themed-muted">{subtitle}</p>
        </div>
      )}

      {/* ⚠️ TWO PEERS, NOT A FLOW. Upload is first and is the default: a
          creator with files on their laptop must never have to touch Google to
          use a batch. */}
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="tablist"
          aria-label="Where the videos come from"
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
            data-testid={`batch-tab-${value}`}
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

        {/* ⛳ THE STEP IS OPTIONAL, AND THIS IS WHAT MAKES IT TRUE HERE.
            OUTSIDE the tablist on purpose: those two tabs answer "where does
            the video come from", and this one has no video to come from. Named
            for what it makes, matching the planner's own "+ New video". */}
        {onAddEmptyRow && (
        <button
          type="button"
          onClick={onAddEmptyRow}
          data-testid="batch-new-row"
          className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] hover:text-themed"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          New video
        </button>
        )}
      </div>

      {source === "upload" ? (
        <div>
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            multiple
            data-testid="batch-file-input"
            className="hidden"
            onChange={(e) => {
              onAddFiles(e.target.files);
              // Lets a creator re-pick a file they just removed. See the
              // snapshot note in BatchPlanPanel.addFiles — this reset EMPTIES
              // the FileList in a real browser, so the handler must copy first.
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className={`flex w-full items-center rounded-md border border-dashed border-themed transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] hover:bg-[var(--surface-hover)] ${
              videoCount === 0
                ? "flex-col gap-1.5 px-4 py-6 text-center"
                : "min-h-11 gap-2 px-3 py-2 text-left"
            }`}
          >
            <UploadCloud
              className={`shrink-0 text-themed-muted ${videoCount === 0 ? "h-5 w-5" : "h-4 w-4"}`}
              aria-hidden
            />
            <span className="text-[13px] font-medium text-themed">
              {videoCount === 0 ? "Choose videos" : "Add more videos"}
            </span>
            {videoCount === 0 && (
              <span className="text-[12px] text-themed-dim">
                Up to {MAX_BATCH_ITEMS} at a time. No Google account needed.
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
              data-testid="batch-scan-error"
              className="flex items-start gap-1.5 text-xs text-[var(--color-danger)]"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {scanError}
            </p>
          )}
          {/* The DECOY GUARD's anchor: this sentence is what stops a creator
              reading a one-time scan as a watched folder. It carried no testid,
              so the guard that exists to keep it on screen could not find it. */}
          <p data-testid="batch-drive-scan-note" className="text-xs text-themed-dim">
            This pulls the videos in once. It does not watch the folder. The
            folder has to be shared with &quot;Anyone with the link&quot;.
          </p>
          {onOpenDriveAutoPost ? (
            <button
              type="button"
              data-testid="batch-drive-watch-cta"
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

      {items.length > 0 && (
        /* A BORDERED scroll region, not a free stack: at 50 rows the cut has to
           read as an edge rather than as a rendering fault. Each row is static
           text and one button, so fifty of them cost one cheap render. */
        <ul
          data-testid="batch-staged"
          className="max-h-64 overflow-y-auto rounded-md border border-themed sm:max-h-[26rem]"
        >
          {items.map((item, i) => (
            <li
              key={item.ref}
              className="flex items-center gap-2 border-b border-themed px-2.5 py-1.5 last:border-b-0"
            >
              <span className="w-6 shrink-0 text-xs tabular-nums text-themed-dim">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-themed">
                {stagedItemLabel(item, i)}
                {!item.source && (
                  <span className="ml-2 text-themed-dim">
                    Nothing attached yet
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() => onRemove(item.ref)}
                aria-label={`Remove ${stagedItemLabel(item, i)}`}
                className="shrink-0 rounded-md p-1.5 text-themed-dim transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] hover:text-[var(--color-danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* ⛳ ONE SENTENCE FOR THE WHOLE BATCH, next to the control it blocks and
          never in a tooltip. */}
      {blocked && (
        <p
          role="status"
          data-testid="batch-blocked"
          className="rounded-md border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] px-3 py-2 text-[12px] text-themed"
          style={{
            backgroundColor: "color-mix(in srgb, var(--color-warning) 10%, transparent)",
          }}
        >
          {blocked}
        </p>
      )}

      {/* The count is always shown; the button only when this screen owns its
          own navigation. See `onNext`. */}
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-themed-dim">
          {items.length === 0
            ? "Nothing staged yet."
            : items.every((it) => it.source)
              ? `${items.length} video${items.length === 1 ? "" : "s"} staged.`
              : /* Counting these as "videos staged" would be a lie about the
                   ones that hold nothing. */
                `${items.length} video${items.length === 1 ? "" : "s"} planned, ${
                  items.filter((it) => !it.source).length
                } with nothing added yet.`}
        </span>
        {onNext && (
          <Button
            type="button"
            onClick={onNext}
            disabled={items.length === 0 || blocked !== null}
            data-testid="batch-continue"
          >
            Continue
          </Button>
        )}
      </div>
    </div>
  );
}
