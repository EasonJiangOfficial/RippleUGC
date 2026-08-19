"use client";

/**
 * EditingQueue - every job this creator sent to an editor, in flight and
 * finished, as blocks you can open.
 *
 * Ported from V2's `AutoEditQueue`. Owner, 2026-08-14: *"blocks for them and
 * when the creator clicks on it it should show the vid, ref vid..."*.
 *
 * ═══ IT IS A VIEW. THERE IS NOTHING TO SYNC. ═══════════════════════════════
 * Every block is one `EditRequest` row from the one fetch the page made. The
 * planner and this page cannot disagree, because they are two renderings of
 * the same row rather than two stores.
 *
 * ═══ NO SECOND WAY TO DO ANYTHING ══════════════════════════════════════════
 * Download, add-to-planner, withdraw and ask-for-changes are the caller's
 * handlers, which all route through components/editing/editing-api.ts. The
 * reference video renders through `VideoDetailBody`, the ONE shared "look at a
 * video" body; no second player was introduced.
 *
 * ═══ CUT FROM V2 ═══════════════════════════════════════════════════════════
 * `LateChoiceCard` (repool-or-refund on an overdue job) is not ported: its two
 * buttons existed to decide where CREDITS went, and main has none. An overdue
 * job is still surfaced - it is marked NEEDS YOU and says so - and the creator
 * withdraws it if they are done waiting. Any credits line in the facts block
 * went with it.
 *
 * Presentational: transport lives in `EditingPageView`, pixels live here.
 */
import { useMemo, useState } from "react";
import { Download, Film, Scissors, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { EditingDeliveredVideo } from "@/components/editing/EditingDeliveredVideo";
import { EditingReferenceVideo } from "@/components/editing/EditingReferenceVideo";
import {
  countLabel,
  EDITING_STATE_META,
  formatDateTime,
  holdsPlannerRow,
  isEditingRequestLate,
  orderEditingQueue,
  type EditingCampaignDto,
  type EditingQueueRow,
  type EditingRequestDto,
} from "@/components/editing/editing-contract";

export interface EditingQueueProps {
  readonly requests: readonly EditingRequestDto[];
  readonly campaigns: readonly EditingCampaignDto[];
  readonly busyIds: ReadonlySet<string>;
  /**
   * FALSE while a leader is viewing this creator's account. Every mutation is
   * refused by the middleware in that mode, so the controls are replaced by a
   * sentence saying why rather than rendered as buttons that would 403.
   */
  readonly canMutate: boolean;
  readonly onDownload: (requestId: string) => Promise<void>;
  readonly onAddToPlanner: (requestId: string, campaignId: string) => Promise<void>;
  readonly onWithdraw: (requestId: string) => Promise<void>;
  readonly onRequestRevision: (requestId: string, note: string) => Promise<void>;
  readonly onStartSending: () => void;
}

function requestLabel(r: EditingRequestDto): string {
  return r.title || r.caption || "Untitled request";
}

/**
 * The status mark: a 7px square plus a micro mono label in the status colour.
 * Never a filled pill.
 *
 * ⚠️ THE LABEL IS THE CARRIER, NOT THE COLOUR. The square restates what the
 * words already say, so the seven states stay apart in greyscale and for
 * anyone who cannot separate the tones.
 */
function StatusMark({ state }: { state: EditingRequestDto["state"] }) {
  const meta = EDITING_STATE_META[state];
  return (
    <span className="flex items-center gap-2">
      <span
        className={`h-[7px] w-[7px] shrink-0 bg-current ${meta.tone}`}
        aria-hidden="true"
      />
      <span className={`font-mono text-[11px] uppercase tracking-wide ${meta.tone}`}>
        {meta.label}
      </span>
    </span>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE REMAKE HISTORY
// ═══════════════════════════════════════════════════════════════════════════

/** Rounds shown expanded before the rest fold into a native disclosure. */
const REVISIONS_SHOWN_EXPANDED = 3;

/**
 * Every remake this creator has asked for, newest first.
 *
 * ⚠️ BUILT FOR A TWENTIETH ROUND, NOT A SECOND. Revisions are unlimited, so
 * this stays readable as the list grows: the newest three are open, the rest
 * collapse into a native `<details>` (no state, no library, keyboard and
 * screen-reader accessible for free), and when the server capped the payload
 * the true total is stated rather than hidden. Nothing implies a maximum.
 */
function RevisionHistory({ request }: { request: EditingRequestDto }) {
  const rounds = request.revisions ?? [];
  if (rounds.length === 0) return null;

  const total = request.revisionCount ?? rounds.length;
  const recent = rounds.slice(0, REVISIONS_SHOWN_EXPANDED);
  const older = rounds.slice(REVISIONS_SHOWN_EXPANDED);
  const notShown = total - rounds.length;

  const Round = ({
    r,
  }: {
    r: NonNullable<EditingRequestDto["revisions"]>[number];
  }) => (
    <li className="border-l-2 border-themed pl-3">
      <p className="font-mono text-[11px] uppercase text-themed-dim">
        Round {r.revisionNumber} · {formatDateTime(r.createdAt)}
      </p>
      <p className="mt-1 whitespace-pre-wrap text-sm text-themed">{r.note}</p>
    </li>
  );

  return (
    <section data-testid="editing-revision-history">
      <h3 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-themed-muted">
        Changes you asked for ({total})
      </h3>
      <ul className="space-y-3">
        {recent.map((r) => (
          <Round key={r.id} r={r} />
        ))}
      </ul>

      {older.length > 0 && (
        <details className="mt-3" data-testid="editing-revision-older">
          <summary className="cursor-pointer font-mono text-sm text-[var(--link)]">
            Show {older.length} earlier round{older.length === 1 ? "" : "s"}
          </summary>
          <ul className="mt-3 space-y-3">
            {older.map((r) => (
              <Round key={r.id} r={r} />
            ))}
          </ul>
        </details>
      )}

      {notShown > 0 && (
        <p
          className="mt-3 font-mono text-[11px] text-themed-dim"
          data-testid="editing-revision-truncated"
        >
          Showing the {rounds.length} most recent of {total}.
        </p>
      )}
    </section>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// ASK FOR A REMAKE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ⚠️ THE COPY NEVER IMPLIES A CAP, because there is not one. No "you have N
 * revisions left", no "final round".
 */
function RemakeForm({
  requestId,
  busy,
  onRequestRevision,
}: {
  requestId: string;
  busy: boolean;
  onRequestRevision: (id: string, note: string) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="editing-open-remake"
        className="text-sm font-medium text-[var(--link)] hover:underline"
      >
        Ask for changes
      </button>
    );
  }

  return (
    <div className="w-full" data-testid="editing-remake-form">
      <label
        htmlFor={`remake-${requestId}`}
        className="mb-1 block font-mono text-[11px] uppercase tracking-wide text-themed-muted"
      >
        What should the editor change?
      </label>
      <textarea
        id={`remake-${requestId}`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={4}
        data-testid="editing-remake-note"
        className="w-full rounded-lg border border-themed bg-transparent p-2 text-sm text-themed focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)]"
      />
      <p className="mt-1 text-sm text-themed-dim">
        Ask for as many rounds as you need. There is no limit.
      </p>
      <div className="mt-2 flex items-center gap-2">
        <Button
          size="sm"
          disabled={busy || note.trim().length === 0}
          onClick={() => {
            void onRequestRevision(requestId, note.trim()).then(() => setNote(""));
          }}
          data-testid="editing-submit-remake"
        >
          Send it back
        </Button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="text-sm text-themed-dim hover:text-themed"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// ONE BLOCK
// ═══════════════════════════════════════════════════════════════════════════

function QueueBlock({ row, onOpen }: { row: EditingQueueRow; onOpen: () => void }) {
  const r = row.request;
  const needsYou = row.attention === "NEEDS_YOU";
  const onPlanner = holdsPlannerRow(r);

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        data-testid="editing-queue-block"
        data-state={r.state}
        data-attention={row.attention}
        data-on-planner={onPlanner ? "true" : "false"}
        className={[
          // h-full: the grid stretches the <li>, and without it a block with
          // fewer lines leaves a ragged gap beside a taller neighbour.
          "h-full w-full rounded-xl border border-themed bg-[var(--surface-secondary)] p-4 text-left",
          "transition-colors duration-150 hover:bg-[var(--surface-hover)]",
          "focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)]",
          // The attention edge is redundant with the "NEEDS YOU" label beside
          // it, so no meaning is carried by colour alone.
          needsYou ? "shadow-[inset_2px_0_0_var(--color-warning)]" : "",
        ].join(" ")}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 flex-1 truncate text-sm font-medium text-themed">
            {requestLabel(r)}
          </p>
          {needsYou && (
            <span className="shrink-0 font-mono text-[11px] uppercase tracking-wide text-[var(--color-warning)]">
              Needs you
            </span>
          )}
        </div>

        <div className="mt-2">
          <StatusMark state={r.state} />
        </div>

        <p className="mt-2 font-mono text-[11px] text-themed-dim">
          {countLabel(r.assets.length, "clip")}
          {r.editor?.name ? ` · ${r.editor.name}` : ""}
          {" · "}
          {formatDateTime(r.createdAt)}
        </p>

        {onPlanner && (
          <p
            className="mt-2 font-mono text-[11px] uppercase tracking-wide text-[var(--link)]"
            data-testid="editing-block-on-planner"
          >
            On your planner
          </p>
        )}
      </button>
    </li>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE DETAIL
// ═══════════════════════════════════════════════════════════════════════════

function QueueDetail({
  row,
  campaigns,
  busy,
  canMutate,
  onClose,
  onDownload,
  onAddToPlanner,
  onWithdraw,
  onRequestRevision,
}: {
  row: EditingQueueRow;
  campaigns: readonly EditingCampaignDto[];
  busy: boolean;
  canMutate: boolean;
  onClose: () => void;
  onDownload: (id: string) => Promise<void>;
  onAddToPlanner: (id: string, campaignId: string) => Promise<void>;
  onWithdraw: (id: string) => Promise<void>;
  onRequestRevision: (id: string, note: string) => Promise<void>;
}) {
  const r = row.request;
  const meta = EDITING_STATE_META[r.state];
  const [campaignId, setCampaignId] = useState(campaigns[0]?.id ?? "");
  const delivered = r.state === "DELIVERED" && r.hasDelivery;
  const alreadyAdded = Boolean(r.scheduledPostId);
  const onPlanner = holdsPlannerRow(r);
  const late = isEditingRequestLate(r);

  return (
    <div className="space-y-6 p-5" data-testid="editing-detail" data-state={r.state}>
      <header>
        <StatusMark state={r.state} />
        <p className="mt-2 text-sm text-themed-muted">{meta.note(r)}</p>
        {late && (
          <p
            className="mt-2 text-sm text-[var(--color-warning)]"
            data-testid="editing-detail-overdue"
          >
            This one is past its deadline. Give the editor a little longer, or
            withdraw it and send the clips again.
          </p>
        )}
      </header>

      {delivered && (
        <section>
          <h3 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-themed-muted">
            The finished cut
          </h3>
          <EditingDeliveredVideo requestId={r.id} />
          {r.deliveryNote && (
            <p className="mt-3 border-l-2 border-themed pl-3 text-sm italic text-themed-muted">
              {r.deliveryNote}
            </p>
          )}
        </section>
      )}

      <section>
        <h3 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-themed-muted">
          The reference it was based on
        </h3>
        <EditingReferenceVideo request={r} />
      </section>

      {r.notes && (
        <section>
          <h3 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-themed-muted">
            Your brief
          </h3>
          <p className="whitespace-pre-wrap text-sm text-themed">{r.notes}</p>
        </section>
      )}

      <RevisionHistory request={r} />

      <section className="space-y-1 font-mono text-[11px] text-themed-dim">
        <p>Sent {formatDateTime(r.createdAt)}</p>
        <p>{countLabel(r.assets.length, "clip")} attached</p>
        {r.editor?.name && <p>Editor: {r.editor.name}</p>}
        {onPlanner && (
          <p data-testid="editing-detail-on-planner">
            This job is holding a post on your planner. That post stays put
            until the cut lands.
          </p>
        )}
      </section>

      <section className="flex flex-wrap items-center gap-2">
        {delivered && (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void onDownload(r.id)}
            data-testid="editing-download"
          >
            <Download className="mr-1.5 h-3.5 w-3.5" />
            Download
          </Button>
        )}

        {delivered &&
          !alreadyAdded &&
          (!canMutate ? (
            <span className="text-sm text-themed-dim" data-testid="editing-add-readonly">
              You are viewing this account, so you cannot add it to the planner.
            </span>
          ) : campaigns.length > 0 ? (
            <>
              <select
                value={campaignId}
                onChange={(e) => setCampaignId(e.target.value)}
                aria-label="Campaign"
                data-testid="editing-campaign-picker"
                className="rounded-lg border border-themed bg-transparent px-2 py-1.5 text-sm text-themed"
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
                onClick={() => void onAddToPlanner(r.id, campaignId)}
                data-testid="editing-add-to-planner"
              >
                Add to planner
              </Button>
            </>
          ) : (
            <span className="text-sm text-themed-dim">
              Create a campaign to add this to the planner.
            </span>
          ))}

        {/* NOT "done". The planner row this created carries the cut on
            `editedVideoId` with `videoId` still null, so `hasUnacceptedEdit`
            holds it and it will NEVER publish until the creator opens the post
            and presses "Use this video". Saying only "Added to your planner."
            is how someone adds three deliveries, believes three posts are
            scheduled, and gets none. The remaining step is named, and the post
            is one click away. */}
        {delivered && alreadyAdded && (
          <span
            className="text-sm text-themed"
            data-testid="editing-already-added"
          >
            <span className="text-[var(--color-success)]">
              Added to your planner.
            </span>{" "}
            One step left: open the post and press &quot;Use this video&quot;,
            or it will not publish.{" "}
            {r.scheduledPostId && (
              <a
                href={`/posts/${r.scheduledPostId}`}
                className="text-[var(--link)] underline"
                data-testid="editing-added-post-link"
              >
                Open the post
              </a>
            )}
          </span>
        )}

        {/* Offered on any delivered cut, planner or not: someone who filed a cut
            and then watched it back is exactly the person who wants another
            round, and the endpoint only cares that it is DELIVERED. */}
        {delivered &&
          (canMutate ? (
            <RemakeForm
              requestId={r.id}
              busy={busy}
              onRequestRevision={onRequestRevision}
            />
          ) : (
            <span
              className="text-sm text-themed-dim"
              data-testid="editing-remake-readonly"
            >
              You are viewing this account, so you cannot ask for changes.
            </span>
          ))}

        {/* Withdraw is AVAILABLE-only, exactly as the endpoint is: once an
            editor is working, cancelling would cancel work already done. */}
        {r.state === "AVAILABLE" &&
          (canMutate ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onWithdraw(r.id)}
              data-testid="editing-withdraw"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-themed-dim hover:text-[var(--color-danger)] disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Withdraw
            </button>
          ) : (
            <span
              className="text-sm text-themed-dim"
              data-testid="editing-withdraw-readonly"
            >
              You are viewing this account, so you cannot withdraw this job.
            </span>
          ))}

        <button
          type="button"
          onClick={onClose}
          className="ml-auto text-sm text-themed-dim hover:text-themed"
        >
          Close
        </button>
      </section>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE QUEUE
// ═══════════════════════════════════════════════════════════════════════════

export function EditingQueue({
  requests,
  campaigns,
  busyIds,
  canMutate,
  onDownload,
  onAddToPlanner,
  onWithdraw,
  onRequestRevision,
  onStartSending,
}: EditingQueueProps) {
  const rows = useMemo(() => orderEditingQueue(requests), [requests]);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = openId ? (rows.find((x) => x.request.id === openId) ?? null) : null;

  const counts = useMemo(() => {
    let needsYou = 0;
    let inFlight = 0;
    for (const row of rows) {
      if (row.attention === "NEEDS_YOU") needsYou += 1;
      else if (row.attention === "IN_FLIGHT") inFlight += 1;
    }
    return { needsYou, inFlight };
  }, [rows]);

  if (rows.length === 0) {
    return (
      <div
        className="rounded-xl border border-dashed border-themed p-8 text-center"
        data-testid="editing-queue-empty"
      >
        <Scissors className="mx-auto h-6 w-6 text-themed-dim" aria-hidden="true" />
        <p className="mt-3 text-base font-medium text-themed">
          You have not sent anything to your editor yet
        </p>
        <p className="mx-auto mt-2 max-w-sm text-sm text-themed-muted">
          This page tracks every video you hand to your editor: what they are
          still working on, what has come back, and what needs you. Send your
          clips with a reference video and the finished cut lands here.
        </p>
        <Button
          size="sm"
          className="mt-4"
          onClick={onStartSending}
          data-testid="editing-queue-empty-cta"
        >
          Send clips to your editor
        </Button>
      </div>
    );
  }

  return (
    <div data-testid="editing-queue">
      <p
        className="mb-4 font-mono text-[11px] uppercase tracking-wide text-themed-muted"
        data-testid="editing-queue-summary"
      >
        {counts.needsYou} needs you · {counts.inFlight} with an editor ·{" "}
        {rows.length} total
      </p>

      {/* One column at 390px, two from `sm`. No fixed widths, so the page never
          scrolls sideways. */}
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {rows.map((row) => (
          <QueueBlock
            key={row.request.id}
            row={row}
            onOpen={() => setOpenId(row.request.id)}
          />
        ))}
      </ul>

      <SlideoutPanel
        open={open !== null}
        onClose={() => setOpenId(null)}
        title={open ? requestLabel(open.request) : "Editing job"}
        width="max-w-3xl"
      >
        {open && (
          <QueueDetail
            row={open}
            campaigns={campaigns}
            busy={busyIds.has(open.request.id)}
            canMutate={canMutate}
            onClose={() => setOpenId(null)}
            onDownload={onDownload}
            onAddToPlanner={onAddToPlanner}
            onWithdraw={onWithdraw}
            onRequestRevision={onRequestRevision}
          />
        )}
      </SlideoutPanel>

      <div className="mt-6 flex items-center gap-2">
        <Film className="h-4 w-4 text-themed-dim" aria-hidden="true" />
        <button
          type="button"
          onClick={onStartSending}
          data-testid="editing-send-more"
          className="text-sm font-medium text-[var(--link)] hover:underline"
        >
          Send more clips to your editor
        </button>
      </div>
    </div>
  );
}
