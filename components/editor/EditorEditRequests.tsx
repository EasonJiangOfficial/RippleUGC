"use client";

/**
 * EditorEditRequests - the assigned editor's half of the editing loop, on
 * /editor/queue above the existing pool queue.
 *
 * Three actions, which are the whole loop from this side: watch the creator's
 * raw clips, take the job on, upload the finished cut. Nothing about a pool,
 * a bid, a payout or a credit appears, because on main the editor is the
 * ASSIGNED editor (`EditorAssignment`) and there is nothing to compete for.
 *
 * Uploading reuses `uploadVideoFile`, the same uploader the creator staged
 * their clips with, so there is ONE upload path in the product and the server
 * receives a `Video` row id it can re-prove ownership of. It is pointed at
 * `/api/editor/videos` because middleware.ts confines an editor session to
 * /editor + /api/editor: the creator mount point 403s an editor, and
 * /api/videos/multipart/* is not in the creator allowlist at all, so a cut over
 * the 16 MiB multipart threshold could never be delivered from here.
 */
import { useCallback, useEffect, useState } from "react";
import { Clapperboard, Download, UploadCloud } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  uploadVideoFile,
  isUploadCancelled,
  EDITOR_VIDEO_UPLOAD_BASE,
} from "@/lib/upload/video-upload";
import { ALLOWED_VIDEO_MIME } from "@/lib/videos/upload-limits";
import { safeJson } from "@/lib/safe-json";
import type { EditorRequestRow } from "@/lib/editing/editor-requests";

const ENDPOINT = "/api/editor/edit-requests";

function shortDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function EditorEditRequests() {
  const [rows, setRows] = useState<EditorRequestRow[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ENDPOINT, { cache: "no-store" });
      if (!res.ok) {
        setRows([]);
        return;
      }
      const body = await safeJson<{ requests?: EditorRequestRow[] }>(res);
      setRows(Array.isArray(body?.requests) ? body.requests : []);
    } catch {
      setRows([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const send = useCallback(
    async (id: string, body: unknown) => {
      setBusyId(id);
      setError(null);
      try {
        const res = await fetch(`${ENDPOINT}/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const payload = await safeJson<{ error?: string }>(res);
          setError(payload?.error ?? "That did not work. Try again.");
          return false;
        }
        await load();
        return true;
      } finally {
        setBusyId(null);
      }
    },
    [load],
  );

  const handleDeliver = useCallback(
    async (id: string, file: File) => {
      setBusyId(id);
      setError(null);
      let videoId: string;
      try {
        ({ videoId } = await uploadVideoFile(file, {
          endpointBase: EDITOR_VIDEO_UPLOAD_BASE,
        }));
      } catch (err) {
        setBusyId(null);
        if (!isUploadCancelled(err)) setError("That cut did not upload. Try again.");
        return;
      }
      await send(id, { action: "DELIVER", deliveredVideoId: videoId });
    },
    [send],
  );

  if (rows === null) {
    return (
      <div className="flex justify-center py-8">
        <RippleLoader />
      </div>
    );
  }

  if (rows.length === 0) return null;

  return (
    <GlassCard className="p-5" data-testid="editor-edit-requests">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-themed">
        <Clapperboard className="h-4 w-4" aria-hidden="true" />
        Clips your creators sent you
      </h2>

      {error && (
        <p
          className="mt-3 text-sm text-[var(--color-danger)]"
          data-testid="editor-edit-requests-error"
        >
          {error}
        </p>
      )}

      <ul className="mt-4 space-y-3">
        {rows.map((row) => {
          const busy = busyId === row.id;
          return (
            <li
              key={row.id}
              className="rounded-xl border border-themed p-4"
              data-testid={`editor-edit-request-${row.id}`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium text-themed">
                  {row.creator.name ?? "A creator"}
                  {row.title ? ` - ${row.title}` : ""}
                </span>
                <span
                  className="text-xs text-themed-muted"
                  data-testid={`editor-edit-request-status-${row.id}`}
                >
                  {row.status === "DELIVERED"
                    ? `Delivered ${shortDate(row.deliveredAt)}`
                    : row.status === "CLAIMED"
                      ? row.mine
                        ? "Yours to edit"
                        : "With another editor"
                      : "Waiting to be started"}
                </span>
              </div>

              {row.notes && (
                <p className="mt-2 whitespace-pre-wrap text-xs text-themed-muted">
                  {row.notes}
                </p>
              )}

              {row.revisions.length > 0 && (
                <p className="mt-2 rounded-lg border border-themed px-3 py-2 text-xs text-themed">
                  Changes asked for: {row.revisions[0]!.note}
                </p>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-3">
                <a
                  href={row.referenceVideoId}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-[var(--link)] underline"
                >
                  Reference video
                </a>
                {row.assets.map((asset) =>
                  asset.url ? (
                    <a
                      key={asset.id}
                      href={asset.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-[var(--link)] underline"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      {asset.filename}
                    </a>
                  ) : (
                    <span key={asset.id} className="text-xs text-themed-dim">
                      {asset.filename} (unavailable)
                    </span>
                  ),
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {row.status === "AVAILABLE" && (
                  <Button
                    size="sm"
                    isLoading={busy}
                    disabled={busy}
                    onClick={() => void send(row.id, { action: "CLAIM" })}
                    data-testid={`editor-edit-request-claim-${row.id}`}
                  >
                    Start editing
                  </Button>
                )}
                {row.status === "CLAIMED" && row.mine && (
                  <label
                    className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-themed px-3 py-1.5 text-xs text-themed hover:bg-[var(--surface-hover)]"
                    data-testid={`editor-edit-request-deliver-${row.id}`}
                  >
                    <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                    {busy ? "Sending..." : "Send the finished cut"}
                    <input
                      type="file"
                      accept={ALLOWED_VIDEO_MIME.join(",")}
                      className="sr-only"
                      disabled={busy}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) void handleDeliver(row.id, file);
                      }}
                    />
                  </label>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </GlassCard>
  );
}
