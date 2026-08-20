"use client";

/**
 * EditorClipAssets — what the EDITOR sees when a creator hands over a job.
 *
 * Before the multi-file hand-off, an editor's read-only post detail showed one
 * video and nothing else, because one video was all a post could carry. A
 * creator who attached six clips, two stills and a music bed still handed over
 * one file. This is the other half: every asset, each with a working download.
 *
 * The list is fetched from `GET /api/editor/posts/[id]/edit-assets`, which
 * fences on `requireEditor().creatorUserIds` and returns short-lived presigned
 * GET URLs. Assets that never finished uploading are not returned at all, so a
 * link here always points at an object that exists.
 *
 * The retired spinner idiom is banned repo-wide; the loading state is
 * `RippleLoader`. Translucent fills use `color-mix`, never `bg-[var(--x)]/NN`
 * (which compiles to nothing on Tailwind 3.4.19). No em dashes in the copy.
 */
import { useEffect, useState } from "react";
import { Download, FileAudio, Film, Image as ImageIcon } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { formatBytes } from "@/lib/editing/edit-assets";

interface Asset {
  id: string;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  downloadUrl: string | null;
}

const ICON: Record<string, typeof Film> = {
  VIDEO: Film,
  IMAGE: ImageIcon,
  AUDIO: FileAudio,
};

const LABEL: Record<string, string> = {
  VIDEO: "Clip",
  IMAGE: "Photo",
  AUDIO: "Sound",
};

export function EditorClipAssets({ endpoint }: { readonly endpoint: string }) {
  const [assets, setAssets] = useState<Asset[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    setAssets(null);
    void (async () => {
      try {
        const res = await fetch(endpoint);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { assets?: Asset[] };
        if (!cancelled) setAssets(data.assets ?? []);
      } catch {
        // A refusal and an empty job look the same to the editor, and that is
        // right: neither is something they can act on from here.
        if (!cancelled) setAssets([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  if (assets === null) {
    return (
      <div className="flex justify-center py-3">
        <RippleLoader variant="inline" label="LOADING" size={18} />
      </div>
    );
  }

  if (assets.length === 0) {
    return (
      <p className="text-xs text-[var(--glass-text-muted)]" data-testid="editor-assets-empty">
        No extra files on this one. The creator sent the video only.
      </p>
    );
  }

  const total = assets.reduce((sum, a) => sum + a.sizeBytes, 0);

  return (
    <div className="flex flex-col gap-1.5" data-testid="editor-clip-assets">
      <ul className="flex flex-col gap-1.5">
        {assets.map((asset) => {
          const Icon = ICON[asset.kind] ?? Film;
          return (
            <li
              key={asset.id}
              data-testid="editor-clip-asset-row"
              className="flex items-center gap-2.5 rounded-lg border border-themed px-2.5 py-2"
              style={{
                backgroundColor: "color-mix(in srgb, var(--color-primary) 5%, transparent)",
              }}
            >
              <Icon
                className="h-4 w-4 shrink-0 text-blue-500 dark:text-blue-400"
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-themed">
                  {asset.filename}
                </p>
                <p className="text-[11px] text-[var(--glass-text-muted)]">
                  {LABEL[asset.kind] ?? "File"} · {formatBytes(asset.sizeBytes)}
                </p>
              </div>
              {asset.downloadUrl ? (
                <a
                  href={asset.downloadUrl}
                  download={asset.filename}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="editor-clip-asset-download"
                  aria-label={`Download ${asset.filename}`}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-themed px-2 text-[11px] font-medium text-themed hover:text-blue-600 dark:hover:text-blue-300"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  Download
                </a>
              ) : (
                <span className="text-[11px] text-[var(--glass-text-muted)]">
                  Link unavailable
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-[11px] text-[var(--glass-text-muted)]">
        {assets.length} {assets.length === 1 ? "file" : "files"} · {formatBytes(total)}
      </p>
    </div>
  );
}
