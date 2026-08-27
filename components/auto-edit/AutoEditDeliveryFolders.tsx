"use client";

/**
 * AutoEditDeliveryFolders — the `/auto-edit` page's deliveries library.
 *
 * Presentational, in the same split every editing surface in this repo uses
 * (components/editing/PostEditRequestPanel.tsx's docblock explains why):
 * transport lives in the caller (`AutoEditPageView`), pixels live here, every
 * input arrives as a prop.
 *
 * Grouping is `groupIntoDeliveryFolders` (lib/editor/deliveries.ts) — ONE
 * implementation, not a second hand-rolled grouping here. Per-item status
 * text is `CREATOR_REQUEST_STATE_META` (lib/editor/creator-request-state-meta.ts)
 * — the SAME seven labels the planner slideout's editing section renders, so
 * "waiting for an editor" reads identically on both surfaces.
 */
import { useState } from "react";
import { Download, FolderOpen, Scissors } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  groupIntoDeliveryFolders,
  deliveryFolderLabel,
} from "@/lib/editor/deliveries";
import { CREATOR_REQUEST_STATE_META, credits } from "@/lib/editor/creator-request-state-meta";
import type { CreatorRequestDto, CampaignDto } from "@/components/editing/edit-request-dto";

export interface AutoEditDeliveryFoldersProps {
  readonly requests: readonly CreatorRequestDto[];
  readonly campaigns: readonly CampaignDto[];
  /** Downloads a single item; resolves the signed URL and opens it. */
  readonly onDownload: (requestId: string) => Promise<void>;
  /** Attaches a delivered item to the planner under the chosen campaign. */
  readonly onAddToPlanner: (requestId: string, campaignId: string) => Promise<void>;
  /** ids currently mid-action, so their controls disable individually rather
   *  than freezing the whole page for one click. */
  readonly busyIds: ReadonlySet<string>;
  readonly onStartSending: () => void;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function ItemCard({
  request,
  campaigns,
  busy,
  onDownload,
  onAddToPlanner,
}: {
  request: CreatorRequestDto;
  campaigns: readonly CampaignDto[];
  busy: boolean;
  onDownload: (id: string) => Promise<void>;
  onAddToPlanner: (id: string, campaignId: string) => Promise<void>;
}) {
  const meta = CREATOR_REQUEST_STATE_META[request.state];
  const [campaignId, setCampaignId] = useState(campaigns[0]?.id ?? "");
  const delivered = request.state === "DELIVERED" && request.hasDelivery;
  const alreadyAdded = Boolean(request.addedScheduledPostId);

  return (
    <li
      className="rounded-xl border border-themed p-4"
      data-testid="auto-edit-delivery-item"
      data-state={request.state}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-themed">
            {request.title || request.caption || "Untitled request"}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <div className={`h-[7px] w-[7px] shrink-0 bg-current ${meta.tone}`} />
            <span className={`text-micro font-mono uppercase ${meta.tone}`}>
              {meta.label}
            </span>
          </div>
          <p className="mt-1 text-xs text-themed-muted">{meta.note(request)}</p>
          <p className="mt-1 text-xs text-themed-dim">
            {credits(request.assets.length, "ingredient")}
            {request.editor?.name ? ` · Editor: ${request.editor.name}` : ""}
            {" · Sent "}
            {formatDateTime(request.createdAt)}
          </p>
          {request.deliveryNote && (
            <p className="mt-2 border-l-2 border-themed pl-3 text-xs italic text-themed-muted">
              {request.deliveryNote}
            </p>
          )}
        </div>
      </div>

      {delivered && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void onDownload(request.id)}
            data-testid="auto-edit-download"
          >
            <Download className="mr-1.5 h-3.5 w-3.5" />
            Download
          </Button>

          {alreadyAdded ? (
            <span className="text-xs text-[var(--color-success)]">
              Added to planner
            </span>
          ) : campaigns.length > 0 ? (
            <div className="flex items-center gap-2">
              <select
                value={campaignId}
                onChange={(e) => setCampaignId(e.target.value)}
                aria-label="UGC Deal"
                className="rounded-lg border border-themed bg-transparent px-2 py-1.5 text-xs text-themed"
                data-testid="auto-edit-campaign-picker"
              >
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                disabled={busy || !campaignId}
                onClick={() => void onAddToPlanner(request.id, campaignId)}
                data-testid="auto-edit-add-to-planner"
              >
                Add to planner
              </Button>
            </div>
          ) : (
            <span className="text-xs text-themed-dim">
              Create a UGC Deal to add this to the planner.
            </span>
          )}
        </div>
      )}
    </li>
  );
}

export function AutoEditDeliveryFolders({
  requests,
  campaigns,
  onDownload,
  onAddToPlanner,
  busyIds,
  onStartSending,
}: AutoEditDeliveryFoldersProps) {
  const [downloadingFolder, setDownloadingFolder] = useState<string | null>(null);
  const folders = groupIntoDeliveryFolders(requests);

  if (folders.length === 0) {
    return (
      <div
        className="rounded-xl border border-dashed border-themed p-8 text-center"
        data-testid="auto-edit-empty-state"
      >
        <Scissors className="mx-auto h-6 w-6 text-themed-dim" aria-hidden />
        <p className="mt-3 text-sm font-medium text-themed">
          Nothing here yet
        </p>
        <p className="mt-1 text-xs text-themed-muted">
          Send a clip to the editors and it lands here the moment it&apos;s
          delivered.
        </p>
        <Button size="sm" className="mt-4" onClick={onStartSending}>
          Send clips to an editor
        </Button>
      </div>
    );
  }

  async function downloadFolder(items: readonly CreatorRequestDto[]) {
    const key = items[0]?.batchGroupId ?? "singles";
    setDownloadingFolder(key);
    try {
      const deliverable = items.filter(
        (r) => r.state === "DELIVERED" && r.hasDelivery,
      );
      // Sequential, not Promise.all: this is a small, user-triggered click
      // (a folder holds at most a handful of items), not a page-load fan-out
      // — matching the per-item endpoint's own one-at-a-time convention
      // (asset-bundle.ts's "one bad object must not fail the rest") without
      // opening N concurrent presign requests for one click.
      for (const r of deliverable) {
        await onDownload(r.id);
      }
    } finally {
      setDownloadingFolder(null);
    }
  }

  return (
    <div className="space-y-6" data-testid="auto-edit-delivery-folders">
      {folders.map((folder) => {
        const deliveredCount = folder.items.filter(
          (r) => r.state === "DELIVERED" && r.hasDelivery,
        ).length;
        const isDownloadingThis = downloadingFolder === folder.key;
        return (
          <section
            key={folder.key}
            className="rounded-2xl border border-themed p-4"
            data-testid="auto-edit-batch-folder"
            data-folder-kind={folder.kind}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-themed-dim" aria-hidden />
                <h3 className="text-sm font-medium text-themed">
                  {deliveryFolderLabel(folder)}
                </h3>
              </div>
              {deliveredCount > 1 && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isDownloadingThis}
                  onClick={() => void downloadFolder(folder.items)}
                  data-testid="auto-edit-download-folder"
                >
                  {isDownloadingThis ? (
                    <RippleLoader
                      variant="inline"
                      hideLabel
                      color="current"
                      label="Preparing downloads"
                      size={12}
                    />
                  ) : (
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Download all ({deliveredCount})
                </Button>
              )}
            </div>
            <ul className="mt-3 space-y-2">
              {folder.items.map((r) => (
                <ItemCard
                  key={r.id}
                  request={r}
                  campaigns={campaigns}
                  busy={busyIds.has(r.id)}
                  onDownload={onDownload}
                  onAddToPlanner={onAddToPlanner}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
