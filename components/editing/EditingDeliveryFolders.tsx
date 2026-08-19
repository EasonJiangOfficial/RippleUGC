"use client";

/**
 * EditingDeliveryFolders - the deliveries library: what came BACK, in the
 * folder it arrived in, with download and "add to planner".
 *
 * Ported from V2's `AutoEditDeliveryFolders`. Owner, verbatim: *"when the
 * editor submits them it just shows up on the eidting page in folders of
 * batches, and you can download the vids or add them to post planner"*.
 *
 * Grouping is `groupDeliveriesByDay` (editing-contract.ts) - ONE
 * implementation, not a second hand-rolled grouping here - and per-item status
 * text is `EDITING_STATE_META`, the SAME labels the queue tab renders, so
 * "delivered" reads identically on both.
 *
 * ⚠️ FOLDERS ARE DAYS, NOT BATCH IDS. See `groupDeliveriesByDay` for why: the
 * schema port dropped `EditRequest.batchGroupId` along with the bulk-send route
 * that minted it.
 *
 * Presentational: transport lives in `EditingPageView`, pixels live here.
 */
import { useState } from "react";
import { Download, FolderOpen, Scissors } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  countLabel,
  EDITING_STATE_META,
  formatDateTime,
  groupDeliveriesByDay,
  type EditingCampaignDto,
  type EditingRequestDto,
} from "@/components/editing/editing-contract";

export interface EditingDeliveryFoldersProps {
  readonly requests: readonly EditingRequestDto[];
  readonly campaigns: readonly EditingCampaignDto[];
  /** Ids mid-action, so one item's controls disable without freezing the page. */
  readonly busyIds: ReadonlySet<string>;
  /** FALSE while a leader views this account: every non-GET is refused. */
  readonly canMutate: boolean;
  readonly onDownload: (requestId: string) => Promise<void>;
  readonly onAddToPlanner: (requestId: string, campaignId: string) => Promise<void>;
  readonly onStartSending: () => void;
}

function ItemCard({
  request,
  campaigns,
  busy,
  canMutate,
  onDownload,
  onAddToPlanner,
}: {
  request: EditingRequestDto;
  campaigns: readonly EditingCampaignDto[];
  busy: boolean;
  canMutate: boolean;
  onDownload: (id: string) => Promise<void>;
  onAddToPlanner: (id: string, campaignId: string) => Promise<void>;
}) {
  const meta = EDITING_STATE_META[request.state];
  const [campaignId, setCampaignId] = useState(campaigns[0]?.id ?? "");
  const alreadyAdded = Boolean(request.scheduledPostId);

  return (
    <li
      className="rounded-xl border border-themed p-4"
      data-testid="editing-delivery-item"
      data-state={request.state}
    >
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-themed">
          {request.title || request.caption || "Untitled request"}
        </p>
        <div className="mt-1 flex items-center gap-2">
          <div
            className={`h-[7px] w-[7px] shrink-0 bg-current ${meta.tone}`}
            aria-hidden="true"
          />
          <span
            className={`font-mono text-[11px] uppercase tracking-wide ${meta.tone}`}
          >
            {meta.label}
          </span>
        </div>
        <p className="mt-1 text-xs text-themed-muted">{meta.note(request)}</p>
        <p className="mt-1 text-xs text-themed-dim">
          {countLabel(request.assets.length, "clip")}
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

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => void onDownload(request.id)}
          data-testid="editing-delivery-download"
        >
          <Download className="mr-1.5 h-3.5 w-3.5" />
          Download
        </Button>

        {alreadyAdded ? (
          <span className="text-xs text-[var(--color-success)]">
            Added to planner
          </span>
        ) : !canMutate ? (
          <span className="text-xs text-themed-dim">
            You are viewing this account, so you cannot add it to the planner.
          </span>
        ) : campaigns.length > 0 ? (
          <div className="flex items-center gap-2">
            <select
              value={campaignId}
              onChange={(e) => setCampaignId(e.target.value)}
              aria-label="Campaign"
              className="rounded-lg border border-themed bg-transparent px-2 py-1.5 text-xs text-themed"
              data-testid="editing-delivery-campaign-picker"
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
              data-testid="editing-delivery-add-to-planner"
            >
              Add to planner
            </Button>
          </div>
        ) : (
          <span className="text-xs text-themed-dim">
            Create a campaign to add this to the planner.
          </span>
        )}
      </div>
    </li>
  );
}

export function EditingDeliveryFolders({
  requests,
  campaigns,
  busyIds,
  canMutate,
  onDownload,
  onAddToPlanner,
  onStartSending,
}: EditingDeliveryFoldersProps) {
  const [downloadingFolder, setDownloadingFolder] = useState<string | null>(null);
  const folders = groupDeliveriesByDay(requests);

  if (folders.length === 0) {
    return (
      <div
        className="rounded-xl border border-dashed border-themed p-8 text-center"
        data-testid="editing-deliveries-empty"
      >
        <Scissors className="mx-auto h-6 w-6 text-themed-dim" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium text-themed">Nothing here yet</p>
        <p className="mt-1 text-xs text-themed-muted">
          Send clips to your editor and they land here the moment the cut is
          delivered.
        </p>
        <Button size="sm" className="mt-4" onClick={onStartSending}>
          Send clips to your editor
        </Button>
      </div>
    );
  }

  async function downloadFolder(
    key: string,
    items: readonly EditingRequestDto[],
  ) {
    setDownloadingFolder(key);
    try {
      // Sequential, not Promise.all: this is one user-triggered click on a
      // handful of items, and firing N concurrent presign requests for one
      // click buys nothing.
      for (const r of items) {
        await onDownload(r.id);
      }
    } finally {
      setDownloadingFolder(null);
    }
  }

  return (
    <div className="space-y-6" data-testid="editing-delivery-folders">
      {folders.map((folder) => {
        const isDownloadingThis = downloadingFolder === folder.key;
        return (
          <section
            key={folder.key}
            className="rounded-2xl border border-themed p-4"
            data-testid="editing-delivery-folder"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-themed-dim" aria-hidden="true" />
                <h3 className="text-sm font-medium text-themed">{folder.label}</h3>
              </div>
              {folder.items.length > 1 && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isDownloadingThis}
                  onClick={() => void downloadFolder(folder.key, folder.items)}
                  data-testid="editing-download-folder"
                >
                  {isDownloadingThis ? (
                    <RippleLoader
                      variant="inline"
                      hideLabel
                      color="current"
                      label="Preparing downloads"
                      size={12}
                      className="mr-1.5"
                    />
                  ) : (
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Download all ({folder.items.length})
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
                  canMutate={canMutate}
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
