"use client";

/**
 * The staging screen shared by BOTH bulk flows. Its heading is a PROP, because
 * the two flows take different material: raw clips on the plan side, finished
 * cuts on the post side.
 *
 * ═══ WHY IT LEFT `BatchPlanPanel` (2026-08) ═══════════════════════════════
 * Owner: *"creators should be able to upload multiple finished videos and
 * schedule them"*. That is a second bulk flow (`BatchPostPanel`) whose FIRST
 * screen is the identical question — a multi-file picker, a Drive folder scan,
 * a staged list with per-row removal, and the `MAX_BATCH_ITEMS` ceiling.
 *
 * Copying it would have been the "second bespoke uploader" this epic already
 * refused once when it deleted `BatchDriveModal`. So the body below is a
 * verbatim move out of `BatchPlanPanel`, with ONE addition: the subtitle, which
 * is the only sentence that differs between "each one becomes a planner row"
 * and "each one becomes a scheduled post".
 *
 * ⚠️ THE TESTIDS AND THE `data-batch-continue` HOOK MOVED WITH IT UNCHANGED.
 * `__tests__/components/BatchPlanPanel.test.tsx` and `e2e/visual/capture.ts`
 * select on them.
 */
import { useRef } from "react";
import {
  AlertCircle,
  FolderSearch,
  Trash2,
  UploadCloud,
} from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { MAX_BATCH_ITEMS, type BatchSource } from "@/lib/planner/batch-plan";

/**
 * This tab is a ONE-TIME folder scan, not the Drive watch folder. A creator
 * hunting for auto-post who lands here loses minutes on a plausible decoy
 * (HANDOFF-V2 A8). The label and this sentence have to say so.
 */
export const DRIVE_BATCH_SCAN_ONCE_COPY =
  "This scans the folder once. New files you add later are not watched. To auto-post every new drop, open Your accounts and tap Google Drive.";

/**
 * One video the creator has staged but not yet committed.
 *
 * Shared by both bulk panels — `BatchPlanPanel` turns these into planner rows,
 * `BatchPostPanel` turns them into scheduled posts. The shape is identical
 * because the STAGING is identical; what differs is what happens on commit.
 */
export interface StagedItem {
  readonly ref: string;
  readonly source: BatchSource;
  readonly filename: string;
  readonly file?: File;
  readonly driveFileId?: string;
  readonly description: string;
}

let refSeq = 0;
/** Stable per-item key. Survives retries; the server echoes it back. */
export const nextStagedRef = () =>
  `batch-${Date.now().toString(36)}-${(refSeq += 1)}`;

export function BatchSourceScreen({
  heading,
  subtitle,
  source,
  onSource,
  items,
  onAddFiles,
  onRemove,
  folderUrl,
  onFolderUrl,
  scanning,
  scanError,
  onScan,
  onNext,
}: {
  /** What each staged file becomes. The one sentence the two flows disagree on. */
  /**
   * The two bulk flows stage the same way but are doing different things, and
   * the owner wants the copy to say so (2026-08-10): the PLAN flow takes raw
   * clips ("Upload your clips"), the POST flow takes finished cuts ("Upload
   * your finished videos"). Both are statements, not questions — the previous
   * shared "Where are the videos?" was rejected for asking rather than telling.
   */
  readonly heading: string;
  readonly subtitle: string;
  readonly source: BatchSource;
  readonly onSource: (s: BatchSource) => void;
  readonly items: readonly StagedItem[];
  readonly onAddFiles: (f: FileList | null) => void;
  readonly onRemove: (ref: string) => void;
  readonly folderUrl: string;
  readonly onFolderUrl: (v: string) => void;
  readonly scanning: boolean;
  readonly scanError: string;
  readonly onScan: () => void;
  readonly onNext: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-base font-semibold text-themed">{heading}</h2>
        <p className="mt-1 text-sm text-themed-muted">{subtitle}</p>
      </div>

      {/* ⚠️ TWO PEERS, NOT A FLOW. Upload is first and is selected by default:
          the epic removed Drive as a REQUIREMENT, and a creator with files on
          their laptop must never have to touch Google to batch. */}
      <div
        role="tablist"
        aria-label="Where the videos come from"
        className="inline-flex rounded-xl border border-themed p-0.5"
      >
        {(
          [
            ["upload", "Upload files", UploadCloud],
            ["drive", "Scan a Drive folder", FolderSearch],
          ] as const
        ).map(([value, label, Icon]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={source === value}
            onClick={() => onSource(value)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-control transition-colors ${
              source === value
                ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {label}
          </button>
        ))}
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
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-themed px-4 py-8 text-center transition-colors hover:border-[var(--color-primary)]"
          >
            <UploadCloud className="h-6 w-6 text-themed-muted" aria-hidden />
            <span className="text-sm font-medium text-themed">
              Choose videos
            </span>
            <span className="text-control text-themed-dim">
              Up to {MAX_BATCH_ITEMS} at a time. No Google account needed.
            </span>
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input
              value={folderUrl}
              onChange={(e) => onFolderUrl(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/..."
              aria-label="Google Drive folder link"
            />
            <Button
              variant="secondary"
              onClick={onScan}
              disabled={scanning || !folderUrl.trim()}
              isLoading={scanning}
            >
              Scan
            </Button>
          </div>
          {scanError && (
            <p className="flex items-start gap-1.5 text-control text-[var(--color-danger)]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {scanError}
            </p>
          )}
          <p className="text-control text-themed-dim">
            The folder has to be shared with &quot;Anyone with the link&quot;.
          </p>
          <p
            className="text-control text-themed-muted"
            data-testid="drive-batch-scan-once"
          >
            {DRIVE_BATCH_SCAN_ONCE_COPY}
          </p>
        </div>
      )}

      {items.length > 0 && (
        <ul className="max-h-64 divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-themed">
          {items.map((item) => (
            <li key={item.ref} className="flex items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-control text-themed">
                {item.filename}
              </span>
              <button
                type="button"
                onClick={() => onRemove(item.ref)}
                aria-label={`Remove ${item.filename}`}
                className="rounded-md p-1 text-themed-dim transition-colors hover:text-[var(--color-danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between gap-3">
        <span className="text-control text-themed-dim">
          {items.length === 0
            ? "Nothing staged yet."
            : `${items.length} video${items.length === 1 ? "" : "s"} staged.`}
        </span>
        <Button
          onClick={onNext}
          disabled={items.length === 0}
          data-batch-continue=""
        >
          Continue
        </Button>
      </div>
    </div>
  );
}
