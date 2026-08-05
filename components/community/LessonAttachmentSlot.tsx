"use client";

/**
 * One course-lesson content slot (video or PDF): its state, the file picker,
 * and — while an upload is running — a real progress bar and a real cancel.
 *
 * Those last two are the point of this component existing. The slot previously
 * showed a bare spinner for the entire transfer and offered no way out, which
 * is merely unhelpful for a 25 MB PDF and completely unusable for the multi-GB
 * videos the multipart path now accepts: no way to tell a stalled upload from
 * a slow one, and no way to abandon a mistake short of reloading the page.
 *
 * The progress number is REAL bytes transferred, aggregated across concurrently
 * uploading parts by `lib/upload/multipart-upload` — not a timed animation.
 *
 * Lives in its own file rather than inline in the course page for two reasons:
 * the video and PDF slots were two near-identical blocks that could drift, and
 * a component this stateful is worth being able to render in isolation.
 */
import { Trash2, Upload, X } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/** An in-flight attachment upload: how far along, and how to stop it. */
export type UploadProgress = {
  pct: number;
  controller: AbortController;
  /**
   * Every byte is sent and the server is assembling the parts.
   *
   * Byte progress reaches 100% when the last part leaves the browser, but
   * `CompleteMultipartUpload` still has to stitch a multi-GB file together.
   * Without this the pill sits at "100%" through that window, so a slow
   * finalize is indistinguishable from a dead one — which is how a 2 GB upload
   * got reported as "stuck at 100%".
   */
  finalizing?: boolean;
} | null;

export interface LessonAttachmentSlotProps {
  kind: "video" | "pdf";
  /** Title-case form used in the filled pill: "Video ✓" / "PDF ✓". */
  label: string;
  /**
   * Mid-sentence form: "No video" but "No PDF". Passed rather than derived —
   * lowercasing the label would turn "No PDF" into "No pdf", and these exact
   * strings are what the leader reads and what the page's tests select on.
   */
  noun: string;
  accept: string;
  filled: boolean;
  upload: UploadProgress;
  onPick: (file: File) => void;
  onRemove: () => void;
}

export function LessonAttachmentSlot({
  kind,
  label,
  noun,
  accept,
  filled,
  upload,
  onPick,
  onRemove,
}: LessonAttachmentSlotProps) {
  if (upload) {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-lg surface-card px-2 py-1 text-[11px]">
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label={`Uploading ${noun}`}
          size={14}
        />
        {/* The slot's own name stays visible WHILE uploading. Caught in visual
            verification: without it, a lesson with both a video and a PDF in
            flight showed two identical anonymous progress bars, and the only
            thing distinguishing them was an aria-label no sighted user reads. */}
        <span className="font-medium text-themed-muted">{label}</span>
        {/* Honest bytes-transferred, straight from the uploader — not a fake
            animation. The fixed width keeps the pill from reflowing as the
            digits change. */}
        <span
          role="progressbar"
          aria-label={`${label} upload progress`}
          aria-valuenow={upload.finalizing ? 100 : upload.pct}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 w-20 overflow-hidden rounded-full bg-black/10 dark:bg-white/15"
        >
          <span
            className="block h-full rounded-full bg-[var(--color-primary)] transition-[width] duration-200"
            style={{ width: `${upload.pct}%` }}
          />
        </span>
        {/* Once finalizing, the percentage is a lie by omission — it has been
            100 for a while and will not move again. Say what is actually
            happening instead. */}
        <span className="text-right tabular-nums text-themed-muted">
          {upload.finalizing ? "Finishing up…" : `${upload.pct}%`}
        </span>
        <button
          onClick={() => upload.controller.abort()}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-themed-muted hover:text-themed focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40"
          aria-label={`Cancel ${noun} upload`}
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    );
  }

  return (
    <div className="inline-flex items-center gap-1.5 rounded-lg surface-card px-2 py-1 text-[11px]">
      <span className="font-medium text-themed-muted">
        {filled ? `${label} ✓` : `No ${noun}`}
      </span>
      <label className="inline-flex cursor-pointer items-center gap-1 text-themed-muted hover:text-themed">
        <Upload className="h-3.5 w-3.5" />
        {filled ? "Replace" : "Upload"}
        <input
          type="file"
          accept={accept}
          className="hidden"
          data-testid={`lesson-${kind}-input`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            // Reset so picking the SAME file twice in a row still fires change.
            e.target.value = "";
            if (f) onPick(f);
          }}
        />
      </label>
      {filled && (
        <button
          onClick={onRemove}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-[color-mix(in_srgb,var(--color-danger)_70%,transparent)] hover:text-[var(--color-danger)] focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40"
          aria-label={`Remove ${noun}`}
        >
          <Trash2 className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}
