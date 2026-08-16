"use client";

/**
 * AutoEditQueue — the EDITING queue: every job this creator sent to an editor,
 * in flight and finished, as blocks you can open.
 *
 * Owner, 2026-08-14: *"add a editing page too showing all things editing in
 * que, posts in post planner that are using auto editing should sync with stuff
 * in here, it should just be kinda a different view"*, clarified as *"for the
 * creator side, all the jobs htey sent out, the finished ones, ect"* and
 * *"blocks for them and when the creator clicks on it it should show the vid,
 * ref vid…"*.
 *
 * ═══ IT IS A VIEW. THERE IS NOTHING TO SYNC. ═══════════════════════════════
 * Every block is one `EditRequest` row, read by `listCreatorEditRequests`
 * (lib/editor/creator-requests.ts) — the SAME function, through the SAME
 * `GET /api/editing/requests`, that the deliveries tab beside this one uses and
 * that `getEditRequestForScheduledPost` narrows for the planner row slideout.
 * There is no queue table, no mirror, no cache and no reconciling job, so the
 * planner and this page cannot disagree: they are two renderings of one row.
 *
 * The one place that could have drifted is "which planner posts are using auto
 * editing", because the publish pipeline HOLDS those rows. It does not drift
 * either: `holdsPlannerRow` calls `isLiveAutoEditRequest`
 * (lib/posts/edit-gates.ts) — the JS twin of the frozen Prisma predicate
 * `LIVE_AUTO_EDIT_REQUEST` that `EDIT_GATED_WHERE` / `NOT_EDIT_GATED_WHERE`
 * spread — on the same two columns. The rule is imported, never restated.
 *
 * ═══ NO SECOND WAY TO DO ANYTHING ══════════════════════════════════════════
 * Download, add-to-planner and withdraw are the caller's handlers, which hit
 * `GET /api/editing/requests/[id]/delivery`,
 * `POST /api/editing/requests/[id]/add-to-planner` and
 * `DELETE /api/editing/requests/[id]` — the endpoints the deliveries tab and
 * the planner slideout already use. The reference video renders through
 * `VideoDetailBody`, the ONE shared "look at a video" body; no second player
 * was introduced.
 *
 * Presentational, in this surface's usual split: transport lives in
 * `AutoEditPageView`, pixels live here, every input arrives as a prop.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, ExternalLink, Film, Scissors, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { VideoDetailBody } from "@/components/inspiration/VideoDetailBody";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import {
  decodeSnapshot,
  safeExternalHref,
  toPlayerPlatform,
  viewOnLabel,
} from "@/lib/planner/reference-video";
import { isLiveAutoEditRequest } from "@/lib/posts/edit-gates";
import {
  CREATOR_REQUEST_STATE_META,
  credits,
  isEditRequestLate,
} from "@/lib/editor/creator-request-state-meta";
import { LateChoiceCard } from "@/components/editing/LateChoiceCard";
import {
  holdsPlannerRow,
  orderCreatorQueue,
  type CreatorQueueRow,
} from "@/lib/editor/creator-request-queue";
import type {
  CampaignDto,
  CreatorRequestDto,
} from "@/components/editing/edit-request-dto";

export interface AutoEditQueueProps {
  readonly requests: readonly CreatorRequestDto[];
  readonly campaigns: readonly CampaignDto[];
  readonly busyIds: ReadonlySet<string>;
  readonly onDownload: (requestId: string) => Promise<void>;
  readonly onAddToPlanner: (requestId: string, campaignId: string) => Promise<void>;
  /** Withdraw an unclaimed request and take the refund. */
  readonly onWithdraw: (requestId: string) => Promise<void>;
  /** After a late repool/refund — reload the list. */
  readonly onLateChoiceDone?: () => void;
  /** Reject a delivered cut with feedback and send it back to the same editor. */
  readonly onRequestRevision: (requestId: string, note: string) => Promise<void>;
  /** Switch the page to its send form — the empty state's next step. */
  readonly onStartSending: () => void;
  /**
   * FALSE while an admin/leader is viewing this creator's account. Every
   * mutation is refused by the middleware in that mode, so the controls are
   * replaced by a sentence saying why rather than rendered as buttons that
   * would 403 on click.
   */
  readonly canMutate: boolean;
}

/**
 * The status mark, exactly as the V2.1 spec words it: "typographic — 7px square
 * dot + micro mono label in the status color. Never a filled pill."
 *
 * ⚠️ THE LABEL IS THE CARRIER, NOT THE COLOUR. The dot restates what the words
 * already say, so the seven states remain distinguishable in greyscale and to
 * anyone who cannot separate the tones.
 */
function StatusMark({ state }: { state: CreatorRequestDto["state"] }) {
  const meta = CREATOR_REQUEST_STATE_META[state];
  return (
    <span className="flex items-center gap-2">
      <span
        className={`h-[7px] w-[7px] shrink-0 bg-current ${meta.tone}`}
        aria-hidden="true"
      />
      <span className={`text-micro font-mono uppercase ${meta.tone}`}>
        {meta.label}
      </span>
    </span>
  );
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

function requestLabel(r: CreatorRequestDto): string {
  return r.title || r.caption || "Untitled request";
}

// ═══════════════════════════════════════════════════════════════════════════
// THE DELIVERED CUT
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Plays the finished cut.
 *
 * ⚠️ THROUGH THE EXISTING DELIVERY ENDPOINT, NOT A NEW ONE. The delivered file
 * lives in private storage and is only reachable through a signed URL, which
 * `GET /api/editing/requests/[id]/delivery` already mints for the Download
 * button. Playing it is the same fetch — so there is one route that decides who
 * may see a delivery, not two. The URL is fetched on OPEN rather than with the
 * list: signed URLs expire, and minting one per block on every page load would
 * both leak them into a list nobody has clicked and spend the presign budget on
 * videos nobody is watching.
 */
function DeliveredVideo({
  requestId,
  onResolve,
}: {
  requestId: string;
  onResolve: (id: string) => Promise<string | null>;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setUrl(null);
    setFailed(false);
    void onResolve(requestId).then((next) => {
      if (!live) return;
      if (next) setUrl(next);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [requestId, onResolve]);

  if (failed) {
    return (
      <p
        className="text-body-sm text-themed-muted"
        data-testid="queue-delivery-unavailable"
      >
        This cut could not be loaded right now. Try the download button, or
        refresh the page.
      </p>
    );
  }

  if (!url) {
    return (
      <div className="flex items-center justify-center py-10">
        <RippleLoader label="Loading the cut" />
      </div>
    );
  }

  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <video
      src={url}
      controls
      playsInline
      preload="metadata"
      data-testid="queue-delivered-video"
      className="max-h-[420px] w-full bg-black"
    />
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE REFERENCE VIDEO
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The video this job was based on, through `VideoDetailBody` — the ONE shared
 * body every "look at one inspiration video" surface in the app renders.
 *
 * `ReferenceVideoViewer` could not be reused verbatim: it REQUIRES a `postId`
 * (it writes a generated transcript into that post's Script field) and an
 * `onUnlink` handler, and an edit request has neither — its reference is
 * immutable and it may not sit on a planner row at all. So the mapping from
 * snapshot to the body's props is done here with the SAME helpers that viewer
 * uses (`toPlayerPlatform`, `selfHealingThumbUrl`, `safeExternalHref`), rather
 * than a second body being written.
 */
function ReferenceVideo({ request }: { request: CreatorRequestDto }) {
  const snapshot = useMemo(
    () => decodeSnapshot(request.referenceVideoSnapshot),
    [request.referenceVideoSnapshot],
  );

  // `source` is the backing Prisma model and only two values are ever stored on
  // an edit request. Anything else (an older row, a hand-edited value) has no
  // insights route to call, so the body is not rendered at all.
  const source =
    request.referenceVideoType === "TREND_VIDEO" ||
    request.referenceVideoType === "PUBLIC_CREATOR_VIDEO"
      ? request.referenceVideoType
      : null;

  if (!snapshot || !source || !request.referenceVideoId) {
    return (
      <p
        className="text-body-sm text-themed-muted"
        data-testid="queue-reference-unavailable"
      >
        The reference video for this job is no longer available.
      </p>
    );
  }

  const viewHref = safeExternalHref(snapshot.videoUrl ?? snapshot.postUrl);

  return (
    <div data-testid="queue-reference-video">
      <VideoDetailBody
        id={request.referenceVideoId}
        source={source}
        platform={toPlayerPlatform(snapshot.platform)}
        // Same three arguments `ReferenceVideoViewer` passes: the id and the
        // source are what `/api/thumbnail` needs to re-fetch an EXPIRED
        // platform thumbnail, so passing the raw URL alone would give back a
        // poster that quietly stops loading a few days after the job was sent.
        posterUrl={selfHealingThumbUrl(
          request.referenceVideoId,
          source,
          snapshot.thumbnailUrl,
        )}
        postUrl={snapshot.postUrl ?? undefined}
        title={snapshot.title?.trim() || "Untitled"}
        subtitle={
          <>
            <span className="uppercase tracking-wider">
              {snapshot.platform ?? "—"}
            </span>
            {viewHref ? (
              <a
                href={viewHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                {viewOnLabel(snapshot.platform)}
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          </>
        }
      />
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// ONE BLOCK
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// THE REMAKE HISTORY
// ═══════════════════════════════════════════════════════════════════════════

/** Rounds shown expanded before the rest fold into a native disclosure. */
const REVISIONS_SHOWN_EXPANDED = 3;

/**
 * Every remake this creator has asked for, newest first.
 *
 * ⚠️ BUILT FOR A TWENTIETH ROUND, NOT A SECOND. Revisions are unlimited (owner,
 * 2026-08-14), so this must stay readable as the list grows: the newest three
 * are open, the rest collapse into a native `<details>` (no state, no library,
 * keyboard and screen-reader accessible for free), and when the server capped
 * the payload the true total is stated rather than hidden. Nothing here implies
 * a maximum.
 */
function RevisionHistory({ request }: { request: CreatorRequestDto }) {
  const rounds = request.revisions ?? [];
  if (rounds.length === 0) return null;

  const total = request.revisionCount ?? rounds.length;
  const recent = rounds.slice(0, REVISIONS_SHOWN_EXPANDED);
  const older = rounds.slice(REVISIONS_SHOWN_EXPANDED);
  const notShown = total - rounds.length;

  const Round = ({ r }: { r: NonNullable<CreatorRequestDto["revisions"]>[number] }) => (
    <li className="border-l-2 border-[var(--hairline)] pl-3">
      <p className="font-mono text-micro uppercase text-themed-dim">
        Round {r.revisionNumber} {"·"} {formatDateTime(r.createdAt)}
      </p>
      <p className="mt-1 whitespace-pre-wrap text-body-sm text-themed">{r.note}</p>
    </li>
  );

  return (
    <section data-testid="queue-revision-history">
      <h3 className="mb-2 font-mono text-micro uppercase text-themed-muted">
        Changes you asked for ({total})
      </h3>
      <ul className="space-y-3">
        {recent.map((r) => (
          <Round key={r.id} r={r} />
        ))}
      </ul>

      {older.length > 0 && (
        <details className="mt-3" data-testid="queue-revision-older">
          {/* NOT caps: `__tests__/design/typography-hierarchy.test.ts` bans
              micro-caps on an interactive control, and a <summary> is one. The
              micro-caps voice stays on the section headings above, which are
              not clickable. */}
          <summary className="cursor-pointer font-mono text-body-sm text-[var(--link)]">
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
          className="mt-3 font-mono text-micro text-themed-dim"
          data-testid="queue-revision-truncated"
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
 * Reject a delivered cut with feedback.
 *
 * ⚠️ THE COPY NEVER IMPLIES A CAP, because there is not one. No "you have N
 * revisions left", no "final round" — and it states the price plainly, since
 * "free" is a fact the creator should not have to infer from a charge that does
 * not arrive.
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
        data-testid="queue-open-remake"
        className="text-body-sm font-medium text-[var(--link)] hover:underline"
      >
        Ask for changes
      </button>
    );
  }

  return (
    <div className="w-full" data-testid="queue-remake-form">
      <label
        htmlFor={`remake-${requestId}`}
        className="mb-1 block font-mono text-micro uppercase text-themed-muted"
      >
        What should the editor change?
      </label>
      <textarea
        id={`remake-${requestId}`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={4}
        data-testid="queue-remake-note"
        className="w-full border border-[var(--hairline)] bg-transparent p-2 text-body-sm text-themed focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)]"
      />
      <p className="mt-1 text-body-sm text-themed-dim">
        Revisions are free, and there is no limit on how many you can ask for.
      </p>
      <div className="mt-2 flex items-center gap-2">
        <Button
          size="sm"
          disabled={busy || note.trim().length === 0}
          onClick={() => {
            void onRequestRevision(requestId, note.trim()).then(() => setNote(""));
          }}
          data-testid="queue-submit-remake"
        >
          Send it back
        </Button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="text-body-sm text-themed-dim hover:text-themed"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function QueueBlock({
  row,
  onOpen,
}: {
  row: CreatorQueueRow;
  onOpen: () => void;
}) {
  const r = row.request;
  const needsYou = row.attention === "NEEDS_YOU";
  const onPlanner = holdsPlannerRow(r, isLiveAutoEditRequest);

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        data-testid="queue-block"
        data-state={r.state}
        data-attention={row.attention}
        data-on-planner={onPlanner ? "true" : "false"}
        className={[
          // Radius 0 and a hairline frame (V2.1: depth is structural). The
          // attention edge is the spec's own selection treatment — a 2px inset
          // rule, never a tinted pill — and it is redundant with the "NEEDS
          // YOU" label beside it so it is not carrying meaning by colour alone.
          "w-full border border-[var(--hairline)] bg-[var(--surface-secondary)] p-4 text-left",
          "transition-colors duration-[120ms] hover:border-[var(--border)]",
          "focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)]",
          needsYou ? "shadow-[inset_2px_0_0_var(--color-warning)]" : "",
        ].join(" ")}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 flex-1 truncate text-body-sm font-medium text-themed">
            {requestLabel(r)}
          </p>
          {needsYou && (
            <span className="shrink-0 font-mono text-micro uppercase text-[var(--color-warning)]">
              Needs you
            </span>
          )}
        </div>

        <div className="mt-2">
          <StatusMark state={r.state} />
        </div>

        <p className="mt-2 font-mono text-micro text-themed-dim">
          {credits(r.assets.length, "ingredient")}
          {r.editor?.name ? ` · ${r.editor.name}` : ""}
          {" · "}
          {formatDateTime(r.createdAt)}
        </p>

        {onPlanner && (
          <p
            className="mt-2 font-mono text-micro uppercase text-[var(--link)]"
            data-testid="queue-block-on-planner"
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
  onResolveDelivery,
  onLateChoiceDone,
}: {
  row: CreatorQueueRow;
  campaigns: readonly CampaignDto[];
  busy: boolean;
  canMutate: boolean;
  onClose: () => void;
  onDownload: (id: string) => Promise<void>;
  onAddToPlanner: (id: string, campaignId: string) => Promise<void>;
  onWithdraw: (id: string) => Promise<void>;
  onRequestRevision: (id: string, note: string) => Promise<void>;
  onResolveDelivery: (id: string) => Promise<string | null>;
  onLateChoiceDone?: () => void;
}) {
  const r = row.request;
  const meta = CREATOR_REQUEST_STATE_META[r.state];
  const [campaignId, setCampaignId] = useState(campaigns[0]?.id ?? "");
  const delivered = r.state === "DELIVERED" && r.hasDelivery;
  const alreadyAdded = Boolean(r.addedScheduledPostId);
  const onPlanner = holdsPlannerRow(r, isLiveAutoEditRequest);

  return (
    <div className="space-y-6 p-5" data-testid="queue-detail" data-state={r.state}>
      <header>
        <StatusMark state={r.state} />
        <p className="mt-2 text-body-sm text-themed-muted">{meta.note(r)}</p>
      </header>

      {/* ── THE FINISHED CUT ────────────────────────────────────────────── */}
      {delivered && (
        <section>
          <h3 className="mb-2 font-mono text-micro uppercase text-themed-muted">
            The finished cut
          </h3>
          <DeliveredVideo requestId={r.id} onResolve={onResolveDelivery} />
          {r.deliveryNote && (
            <p className="mt-3 border-l-2 border-[var(--hairline)] pl-3 text-body-sm italic text-themed-muted">
              {r.deliveryNote}
            </p>
          )}
        </section>
      )}

      {/* ── THE REFERENCE IT WAS BASED ON ───────────────────────────────── */}
      <section>
        <h3 className="mb-2 font-mono text-micro uppercase text-themed-muted">
          The reference it was based on
        </h3>
        <ReferenceVideo request={r} />
      </section>

      {/* ── YOUR BRIEF ──────────────────────────────────────────────────── */}
      {r.notes && (
        <section>
          <h3 className="mb-2 font-mono text-micro uppercase text-themed-muted">
            Your brief
          </h3>
          <p className="whitespace-pre-wrap text-body-sm text-themed">{r.notes}</p>
        </section>
      )}

      {/* ── EVERY REMAKE ASKED FOR SO FAR ───────────────────────────────── */}
      <RevisionHistory request={r} />

      {/* ── FACTS ───────────────────────────────────────────────────────── */}
      <section className="space-y-1 font-mono text-micro text-themed-dim">
        <p>Sent {formatDateTime(r.createdAt)}</p>
        <p>{credits(r.assets.length, "ingredient")} attached</p>
        {r.editor?.name && <p>Editor: {r.editor.name}</p>}
        {r.creditsCharged > 0 && (
          <p>
            {credits(r.creditsCharged)} charged
            {r.refundedAt ? ", refunded" : ""}
          </p>
        )}
        {onPlanner && (
          <p data-testid="queue-detail-on-planner">
            This job is holding a post on your planner. That post stays put
            until the cut lands.
          </p>
        )}
      </section>

      {/* ── ACTIONS, ALL THROUGH THE ENDPOINTS THAT ALREADY EXIST ───────── */}
      <section className="flex flex-wrap items-center gap-2">
        {delivered && (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void onDownload(r.id)}
            data-testid="queue-download"
          >
            <Download className="mr-1.5 h-3.5 w-3.5" />
            Download
          </Button>
        )}

        {delivered &&
          !alreadyAdded &&
          (!canMutate ? (
            <span className="text-body-sm text-themed-dim" data-testid="queue-add-readonly">
              You are viewing this account, so you cannot add it to the planner.
            </span>
          ) : campaigns.length > 0 ? (
            <>
              <select
                value={campaignId}
                onChange={(e) => setCampaignId(e.target.value)}
                aria-label="Campaign"
                data-testid="queue-campaign-picker"
                className="border border-[var(--hairline)] bg-transparent px-2 py-1.5 text-body-sm text-themed"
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
                data-testid="queue-add-to-planner"
              >
                Add to planner
              </Button>
            </>
          ) : (
            <span className="text-body-sm text-themed-dim">
              Create a campaign to add this to the planner.
            </span>
          ))}

        {delivered && alreadyAdded && (
          <span
            className="text-body-sm text-[var(--color-success)]"
            data-testid="queue-already-added"
          >
            Added to your planner.
          </span>
        )}

        {/* ── ASK FOR A REMAKE ─────────────────────────────────────────────
            Offered on a delivered cut whether or not it is already on the
            planner: a creator who filed a cut and then watched it back is
            exactly the person who wants another round, and the endpoint only
            cares that the request is DELIVERED. */}
        {delivered &&
          (canMutate ? (
            <RemakeForm
              requestId={r.id}
              busy={busy}
              onRequestRevision={onRequestRevision}
            />
          ) : (
            <span
              className="text-body-sm text-themed-dim"
              data-testid="queue-remake-readonly"
            >
              You are viewing this account, so you cannot ask for changes.
            </span>
          ))}

        {/* Withdraw is AVAILABLE-only, exactly as the endpoint is: once an
            editor is working, cancelling would be cancelling paid-for labour,
            which nobody has ruled on (see the route's own docblock). */}
        {isEditRequestLate(r.state, r.deliveryDeadlineAt) && canMutate && (
          <LateChoiceCard
            requestId={r.id}
            deliveryDeadlineAt={r.deliveryDeadlineAt}
            disabled={busy}
            onDone={onLateChoiceDone}
          />
        )}

        {r.state === "AVAILABLE" &&
          (canMutate ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onWithdraw(r.id)}
              data-testid="queue-withdraw"
              className="inline-flex items-center gap-1.5 text-body-sm font-medium text-themed-dim hover:text-[var(--color-danger)] disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Withdraw and refund
            </button>
          ) : (
            <span className="text-body-sm text-themed-dim" data-testid="queue-withdraw-readonly">
              You are viewing this account, so you cannot withdraw this job.
            </span>
          ))}

        <button
          type="button"
          onClick={onClose}
          className="ml-auto text-body-sm text-themed-dim hover:text-themed"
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

export function AutoEditQueue({
  requests,
  campaigns,
  busyIds,
  onDownload,
  onAddToPlanner,
  onWithdraw,
  onRequestRevision,
  onStartSending,
  canMutate,
  onLateChoiceDone,
}: AutoEditQueueProps) {
  const rows = useMemo(() => orderCreatorQueue(requests), [requests]);
  const [openId, setOpenId] = useState<string | null>(null);

  const open = openId ? (rows.find((x) => x.request.id === openId) ?? null) : null;

  // Resolves the signed URL for the detail's player. Same endpoint the Download
  // button uses; it returns `{ url }` and nothing else is trusted from it.
  const resolveDelivery = useCallback(async (id: string): Promise<string | null> => {
    try {
      const res = await fetch(`/api/editing/requests/${id}/delivery`);
      if (!res.ok) return null;
      const body = (await res.json()) as { url?: string };
      return typeof body?.url === "string" && body.url ? body.url : null;
    } catch {
      return null;
    }
  }, []);

  const counts = useMemo(() => {
    let needsYou = 0;
    let inFlight = 0;
    for (const row of rows) {
      if (row.attention === "NEEDS_YOU") needsYou += 1;
      else if (row.attention === "IN_FLIGHT") inFlight += 1;
    }
    return { needsYou, inFlight };
  }, [rows]);

  // ── EMPTY: what this page is for, and the one next step ──────────────────
  if (rows.length === 0) {
    return (
      <div
        className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-8 text-center"
        data-testid="queue-empty-state"
      >
        <Scissors className="mx-auto h-6 w-6 text-themed-dim" aria-hidden="true" />
        <p className="mt-3 text-body font-medium text-themed">
          You have not sent anything to an editor yet
        </p>
        <p className="mx-auto mt-2 max-w-sm text-body-sm text-themed-muted">
          This page tracks every video you hand to a Ripple editor: what they
          are still working on, what has come back, and what needs you. Send
          your clips with a reference video and the finished cut lands here.
        </p>
        <Button
          size="sm"
          className="mt-4"
          onClick={onStartSending}
          data-testid="queue-empty-cta"
        >
          Send clips to an editor
        </Button>
      </div>
    );
  }

  return (
    <div data-testid="queue-view">
      <p
        className="mb-4 font-mono text-micro uppercase text-themed-muted"
        data-testid="queue-summary"
      >
        {counts.needsYou} needs you {"·"} {counts.inFlight} with an editor{" "}
        {"·"} {rows.length} total
      </p>

      {/* One column at 390px, two from `sm`. The blocks carry no fixed width, so
          the page never scrolls sideways. */}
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
            onResolveDelivery={resolveDelivery}
            onLateChoiceDone={onLateChoiceDone}
          />
        )}
      </SlideoutPanel>

      {/* The block grid has no other affordance for starting a job, and the
          send form is a tab away rather than a page away. */}
      <div className="mt-6 flex items-center gap-2">
        <Film className="h-4 w-4 text-themed-dim" aria-hidden="true" />
        <button
          type="button"
          onClick={onStartSending}
          data-testid="queue-send-more"
          className="text-body-sm font-medium text-[var(--link)] hover:underline"
        >
          Send more clips to an editor
        </button>
      </div>
    </div>
  );
}
