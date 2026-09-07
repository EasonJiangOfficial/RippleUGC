"use client";

/**
 * EditorClipAssets — the two file trays on an editor's post detail.
 *
 * ── IN: what the creator handed over ──────────────────────────────────────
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
 * ── OUT: what the editor sent back ────────────────────────────────────────
 * `ScheduledPost.editedVideoId` is exactly ONE video, and the next round
 * overwrites it, so a round with a cut plus a thumbnail plus an alternate
 * version had nowhere to put files 2..n and round 1 stopped being reachable
 * once round 2 landed. The delivery tray is `PostEditDelivery`, one row per
 * file, stamped with its round.
 *
 * A delivery is a `Video` THIS editor uploaded through the normal video
 * uploader — the same `uploadVideoFile` the board's "deliver the cut" control
 * already uses — and the route then copies the storage columns off that row.
 * That is why there is no second drop zone protocol here: one upload path, one
 * allowlist, one byte cap.
 *
 * ⛔ NOT A PUBLISH GATE. Attaching a file writes no phase, no `videoId` and no
 * `editedVideoId`. `FINISH { deliveredVideoId }` still names the cut when the
 * board has one. Jobs-list Finish sends no id: the route then promotes the
 * first confirmed VIDEO already on this round's tray. The creator's "Use this
 * video" press is still the only thing that repoints what publishes
 * (`lib/posts/editor-hold.ts` is untouched).
 *
 * A row with `uploadedAt: null` is one whose object never arrived in storage.
 * The editor sees it, marked, because they are the person who can fix it; the
 * creator's listing filters it out so a phantom file is never offered to them.
 *
 * The retired spinner idiom is banned repo-wide; the loading state is
 * `RippleLoader`. Translucent fills use `color-mix`, never `bg-[var(--x)]/NN`
 * (which compiles to nothing on Tailwind 3.4.19). No em dashes in the copy.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  FileAudio,
  Film,
  Image as ImageIcon,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { formatBytes } from "@/lib/editing/edit-assets";
import { MAX_DELIVERIES_PER_ROUND } from "@/lib/editing/edit-deliveries";
import {
  EDITOR_VIDEO_UPLOAD_BASE,
  uploadVideoFile,
} from "@/lib/upload/video-upload";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

interface Asset {
  id: string;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  downloadUrl: string | null;
}

interface Delivery {
  id: string;
  revisionNumber: number;
  kind: string;
  filename: string;
  sizeBytes: number;
  uploadedAt: string | null;
}

const ICON: Record<string, typeof Film> = {
  VIDEO: Film,
  IMAGE: ImageIcon,
  AUDIO: FileAudio,
};

/**
 * The asset kind, as a CATALOGUE KEY rather than a string. A module constant
 * cannot call the hook, and a `Record<string, string>` would widen the value to
 * `string` and lose the compile-time check that the key exists in English.
 */
function kindKey(kind: string) {
  return kind === "VIDEO"
    ? "assets.kind.video"
    : kind === "IMAGE"
      ? "assets.kind.image"
      : kind === "AUDIO"
        ? "assets.kind.audio"
        : "assets.kind.other";
}

/** A translucent fill that actually compiles on Tailwind 3.4.19. */
const TINT = { backgroundColor: "color-mix(in srgb, var(--color-primary) 5%, transparent)" };

/**
 * The delivery endpoint that pairs with an asset endpoint.
 *
 * Derived rather than passed so the tray reaches every surface that already
 * mounts this component, without a second prop every caller has to remember.
 * `null` when the shape is not the one we know, which simply hides the tray.
 */
export function deliveriesEndpointFor(assetsEndpoint: string): string | null {
  return assetsEndpoint.endsWith("/edit-assets")
    ? `${assetsEndpoint.slice(0, -"/edit-assets".length)}/deliveries`
    : null;
}

export function EditorClipAssets({
  endpoint,
  deliveriesEndpoint,
}: {
  readonly endpoint: string;
  /** Defaults to the sibling of `endpoint`. See {@link deliveriesEndpointFor}. */
  readonly deliveriesEndpoint?: string;
}) {
  const outbound = deliveriesEndpoint ?? deliveriesEndpointFor(endpoint);
  return (
    <div className="flex flex-col gap-4">
      <IncomingAssets endpoint={endpoint} />
      {outbound ? <DeliveryTray endpoint={outbound} /> : null}
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────────────
// IN — the creator's clips, photos and sounds.
// ───────────────────────────────────────────────────────────────────────────

function IncomingAssets({ endpoint }: { readonly endpoint: string }) {
  const t = useEditorT("jobs");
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
        <RippleLoader variant="inline" label={t("assets.loading")} size={18} />
      </div>
    );
  }

  if (assets.length === 0) {
    return (
      <p className="text-xs text-[var(--glass-text-muted)]" data-testid="editor-assets-empty">
        {t("assets.empty")}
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
              style={TINT}
            >
              <Icon
                className="h-4 w-4 shrink-0 text-[var(--color-primary)]"
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-themed">
                  {asset.filename}
                </p>
                <p className="text-[11px] text-[var(--glass-text-muted)]">
                  {t("assets.meta", {
                    kind: t(kindKey(asset.kind)),
                    size: formatBytes(asset.sizeBytes),
                  })}
                </p>
              </div>
              {asset.downloadUrl ? (
                <a
                  /* ⚠️ OUR ROUTE, NOT THE PRESIGNED URL. This tray renders the
                     moment it opens, and `asset.downloadUrl` is a 10-minute
                     presigned link signed at that moment — an editor who reads
                     the brief and watches the reference video first would press
                     a dead button. `?download=` re-signs on press, so the href
                     in the DOM never expires while the capability still lives
                     ten minutes. `downloadUrl` is now read ONLY as the health
                     signal for the null branch below. Same shape as
                     app/api/editor/requests/[id]/assets/route.ts. */
                  href={`${endpoint}?download=${encodeURIComponent(asset.id)}`}
                  data-testid="editor-clip-asset-download"
                  aria-label={t("assets.download.aria", {
                    filename: asset.filename,
                  })}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-themed px-2 text-[11px] font-medium text-themed hover:text-[var(--color-primary)]"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  {t("assets.download")}
                </a>
              ) : (
                <span className="text-[11px] text-[var(--glass-text-muted)]">
                  {t("assets.linkUnavailable")}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-[11px] text-[var(--glass-text-muted)]">
        {t(assets.length === 1 ? "assets.total.one" : "assets.total.many", {
          count: assets.length,
          size: formatBytes(total),
        })}
      </p>
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────────────
// OUT — what this editor delivered, and the control that adds to it.
// ───────────────────────────────────────────────────────────────────────────

function DeliveryTray({ endpoint }: { readonly endpoint: string }) {
  const t = useEditorT("jobs");
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(endpoint);
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { deliveries?: Delivery[] };
      return data.deliveries ?? [];
    } catch {
      return [];
    }
  }, [endpoint]);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    void load().then((next) => {
      if (!cancelled) setRows(next);
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  /**
   * Upload each picked file through the SAME video uploader the primary cut
   * uses, then hand the resulting ids to the route in ONE call, so the whole
   * batch lands on one round with a stable order.
   */
  const deliver = async (files: readonly File[]) => {
    if (files.length === 0) return;
    setProblem(null);
    try {
      const videoIds: string[] = [];
      for (const file of files) {
        setBusy(file.name);
        const { videoId } = await uploadVideoFile(file, {
          endpointBase: EDITOR_VIDEO_UPLOAD_BASE,
        });
        videoIds.push(videoId);
      }
      setBusy(t("delivery.busy.attaching"));
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoIds }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        // A cap or an allowlist refusal is a RULE: the server's sentence is the
        // one the editor should read.
        throw new Error(payload.error ?? t("delivery.error.attach"));
      }
      const data = (await res.json()) as { deliveries?: Delivery[] };
      setRows(data.deliveries ?? []);
    } catch (err) {
      setProblem(
        err instanceof Error ? err.message : t("delivery.error.attach"),
      );
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const remove = async (id: string) => {
    setProblem(null);
    setBusy(t("delivery.busy.removing"));
    try {
      const res = await fetch(`${endpoint}?deliveryId=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(t("delivery.error.remove"));
      setRows(await load());
    } catch (err) {
      setProblem(
        err instanceof Error ? err.message : t("delivery.error.remove"),
      );
    } finally {
      setBusy(null);
    }
  };

  if (rows === null) return null;

  return (
    <div className="flex flex-col gap-1.5" data-testid="editor-delivery-tray">
      <p className="text-xs font-medium text-themed">{t("delivery.heading")}</p>

      {rows.length === 0 ? (
        <p
          className="text-[11px] text-[var(--glass-text-muted)]"
          data-testid="editor-deliveries-empty"
        >
          {t("delivery.empty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {rows.map((row) => {
            const Icon = ICON[row.kind] ?? Film;
            return (
              <li
                key={row.id}
                data-testid="editor-delivery-row"
                className="flex items-center gap-2.5 rounded-lg border border-themed px-2.5 py-2"
                style={TINT}
              >
                <Icon
                  className="h-4 w-4 shrink-0 text-[var(--color-success)]"
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-themed">
                    {row.filename}
                  </p>
                  <p className="text-[11px] text-[var(--glass-text-muted)]">
                    {/* The whole line per key. " · did not finish" glued onto
                        a translated prefix would hard-code English clause
                        order. */}
                    {t(
                      row.uploadedAt
                        ? "delivery.round"
                        : "delivery.round.unfinished",
                      {
                        round: row.revisionNumber + 1,
                        size: formatBytes(row.sizeBytes),
                      },
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void remove(row.id)}
                  disabled={busy !== null}
                  data-testid="editor-delivery-remove"
                  aria-label={t("delivery.remove.aria", {
                    filename: row.filename,
                  })}
                  className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-themed px-2 text-[11px] font-medium text-themed hover:text-[var(--color-danger)] disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {busy ? (
        <div className="flex items-center gap-2" data-testid="editor-delivery-busy">
          <RippleLoader variant="inline" label={t("delivery.working")} size={16} />
          <span className="truncate text-[11px] text-[var(--glass-text-muted)]">
            {busy}
          </span>
        </div>
      ) : (
        <label className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-md border border-themed px-2.5 py-2 text-[11px] font-medium text-themed hover:text-[var(--color-success)]">
          <UploadCloud className="h-3.5 w-3.5" aria-hidden />
          {t("delivery.add")}
          <input
            ref={inputRef}
            type="file"
            multiple
            className="sr-only"
            data-testid="editor-delivery-input"
            onChange={(e) =>
              void deliver(Array.from(e.target.files ?? []).slice(0, MAX_DELIVERIES_PER_ROUND))
            }
          />
        </label>
      )}

      {problem ? (
        <p className="text-[11px] text-[var(--color-danger)]" data-testid="editor-delivery-error">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
