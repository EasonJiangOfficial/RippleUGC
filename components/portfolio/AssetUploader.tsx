"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import type { AssetRef } from "@/lib/portfolio/schema";

/**
 * Multi-image uploader. Uploads each file directly to S3 via a presigned PUT
 * (`POST /api/portfolio/upload-url`) and yields `AssetRef`s the form persists.
 */
interface AssetUploaderProps {
  label: string;
  /** Currently-uploaded assets. */
  value: AssetRef[];
  onChange: (next: AssetRef[]) => void;
  /** Max number of assets allowed. */
  max: number;
  /** Single-image mode renders a compact tile. */
  single?: boolean;
  /**
   * `accept` attribute + client-side guard. Defaults to images; pass video
   * mimes for the example-video uploader.
   */
  accept?: string;
  /** Per-file size guard in bytes. Defaults to the 25 MB image cap. */
  maxBytes?: number;
  /** Helper text under the uploader. Defaults to the image hint. */
  hint?: string;
  /** Noun used in error / aria copy ("image" by default, "video", etc.). */
  noun?: string;
}

const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";
const IMAGE_MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_HINT = "JPEG, PNG, WebP or GIF up to 25 MB";

export function AssetUploader({
  label,
  value,
  onChange,
  max,
  single = false,
  accept = IMAGE_ACCEPT,
  maxBytes = IMAGE_MAX_BYTES,
  hint = IMAGE_HINT,
  noun = "image",
}: AssetUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const maxMb = Math.round(maxBytes / (1024 * 1024));

  const uploadOne = useCallback(async (file: File): Promise<AssetRef | null> => {
    if (file.size > maxBytes) {
      setError(`${file.name} exceeds the ${maxMb} MB limit`);
      return null;
    }
    const res = await fetch("/api/portfolio/upload-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        contentType: file.type,
        sizeBytes: file.size,
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Upload failed");
      return null;
    }
    const { storagePath, uploadUrl } = (await res.json()) as {
      storagePath: string;
      uploadUrl: string;
    };
    const put = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file,
    });
    if (!put.ok) {
      setError(`Failed to upload ${file.name}`);
      return null;
    }
    return { storagePath, mimeType: file.type, sizeBytes: file.size };
  }, [maxBytes, maxMb]);

  const handleFiles = useCallback(
    async (files: FileList) => {
      setError(null);
      const remaining = max - value.length;
      const picked = Array.from(files).slice(0, Math.max(0, remaining));
      if (picked.length === 0) {
        if (value.length >= max) setError(`Maximum ${max} reached`);
        return;
      }
      setUploading((n) => n + picked.length);
      const results: AssetRef[] = [];
      for (const file of picked) {
        const ref = await uploadOne(file);
        if (ref) results.push(ref);
        setUploading((n) => n - 1);
      }
      if (results.length > 0) onChange([...value, ...results]);
    },
    [max, value, onChange, uploadOne],
  );

  const remove = (idx: number): void => {
    onChange(value.filter((_, i) => i !== idx));
  };

  return (
    <div>
      {label && (
        <label className="mb-2 block text-sm font-medium text-themed">
          {label}
        </label>
      )}
      <div className="flex flex-wrap gap-3">
        {value.map((asset, idx) => (
          <div
            key={asset.storagePath}
            className="relative h-24 w-24 overflow-hidden border border-[var(--border-strong)] bg-[var(--surface-secondary)]"
          >
            <div className="flex h-full w-full items-center justify-center break-all px-1 text-center font-mono text-mono-data text-themed-dim">
              {asset.storagePath.split("/").pop()?.slice(0, 10)}
            </div>
            <button
              type="button"
              onClick={() => remove(idx)}
              aria-label={`Remove ${noun}`}
              className="absolute right-1 top-1 rounded-full bg-[var(--loud)] p-1 text-[var(--loud-text)] transition-colors duration-state ease-state hover:bg-[var(--color-danger)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}

        {value.length < max && (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="flex h-24 w-24 flex-col items-center justify-center gap-1 border border-dashed border-[var(--border-strong)] bg-[var(--surface)] text-themed-muted transition-colors duration-state ease-state hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
          >
            {uploading > 0 ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={20} />
            ) : (
              <Upload className="h-5 w-5" />
            )}
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">
              {single ? "Upload" : "Add"}
            </span>
          </button>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={!single}
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void handleFiles(e.target.files);
          e.target.value = "";
        }}
      />

      {error && (
        <p className="mt-2 text-body-sm text-[var(--color-danger)]">{error}</p>
      )}
      <p className="mt-1.5 text-body-sm text-themed-dim">
        <span className="tabular-nums">
          {value.length}/{max}
        </span>{" "}
        · {hint}
      </p>
    </div>
  );
}
