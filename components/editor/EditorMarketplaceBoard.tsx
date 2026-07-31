"use client";

/**
 * components/editor/EditorMarketplaceBoard.tsx — THE EDITOR HALF OF Q12.
 *
 * Owner, Q12.2, verbatim: "editors on their dashboard get video requests that
 * they can take. Whoever takes it first gets their request and then it's their
 * job to work on the video. The video is sent to all the editors and whoever
 * takes the job is the one that actually does the editing."
 *
 * The creator half (`components/editing/EditRequestBoard.tsx`) already shipped.
 * This is its mirror: the pool, the Claim control, your own claimed jobs, and
 * the deliver flow.
 *
 * ═══ PROPS-FIRST, LIKE ITS SIBLING ═════════════════════════════════════════
 * This component owns NO transport. Every input is a prop and every action is a
 * callback, which is what lets the visual harness render the REAL component
 * rather than a copy, and what lets the component test drive the real markup
 * without a network. `EditorMarketplaceView` is the thin container that wires it
 * to `/api/editor/requests`.
 *
 * ═══ THE CLAIM IS A RACE, AND THE UI HAS TO SAY SO ═════════════════════════
 * Losing a claim is a NORMAL outcome here, not an error — with a first-to-claim
 * pool it will happen to every editor. So a 409 is rendered as a neutral,
 * self-explanatory "another editor got there first" on the row itself, and the
 * row is dropped from the list on refresh. Rendering it in the red error tone
 * used for real failures would teach editors that the product is broken when it
 * is working exactly as specified.
 *
 * ═══ Q14's TWO OUTCOMES ARE TWO DIFFERENT STORIES ══════════════════════════
 * `CLAIM_TIMEOUT` (nobody claimed it) and `DELIVERY_TIMEOUT` (an editor claimed
 * it and never delivered) are rendered with different labels, tones, icons and
 * copy — and a DELIVERY_TIMEOUT on your OWN claim says "you", not "an editor".
 * Collapsing them into one grey "cancelled" row is the specific failure this
 * surface is required not to have.
 *
 * ⛔ The retired spinner idiom is banned repo-wide (guard:
 * `app/__tests__/boot-path-ripple-loader.test.tsx`). Every busy state here uses
 * `RippleLoader`. Note the guard is a TEXTUAL scan of source files, so the
 * banned class name must not appear even inside a comment — which is why this
 * paragraph describes it rather than quoting it.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileVideo,
  Globe,
  Hourglass,
  Inbox,
  Layers,
  Paperclip,
  RotateCcw,
  ShieldAlert,
  Upload,
  UserX,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";

// ═══════════════════════════════════════════════════════════════════════════
// WIRE TYPES — the JSON shape GET /api/editor/requests returns
// ═══════════════════════════════════════════════════════════════════════════

export interface EditorRequestDto {
  id: string;
  creatorUserId: string;
  creatorName: string | null;
  brandId: string | null;
  title: string | null;
  caption: string | null;
  notes: string | null;
  referenceVideoId: string;
  assetCount: number;
  status: string;
  /** Q14 — `CLAIM_TIMEOUT` | `DELIVERY_TIMEOUT` | `CREATOR` | null. */
  cancelReason: string | null;
  cancelledAt: string | null;
  claimedAt: string | null;
  claimDeadlineAt: string;
  deliveryDeadlineAt: string | null;
  deliveredAt: string | null;
  deliveryNote: string | null;
  hasDelivery: boolean;
  /** TRUE ⇒ the viewer is this row's editor. */
  mine: boolean;
  reclaimCount: number;
  createdAt: string;
}

export interface EditorScopeDto {
  globalScope: boolean;
  active: boolean;
  actingBrandId: string | null;
}

export interface EditorMarketplaceQueueDto {
  available: EditorRequestDto[];
  claimed: EditorRequestDto[];
  delivered: EditorRequestDto[];
  lapsed: EditorRequestDto[];
  scope: EditorScopeDto;
}

export type ActionResult = { ok: boolean; status?: number; error?: string };

export interface EditorMarketplaceBoardProps {
  queue: EditorMarketplaceQueueDto | null;
  loading?: boolean;
  /** A page-level failure (the queue could not be loaded). Row-level failures
   *  are rendered on their row, never here. */
  loadError?: string | null;
  onClaim?: (id: string) => Promise<ActionResult>;
  onDeliver?: (
    id: string,
    file: File,
    note: string | null,
  ) => Promise<ActionResult>;
  onRefresh?: () => void;
  /** Fixed clock for deterministic screenshots/tests. */
  now?: Date;
}

// ═══════════════════════════════════════════════════════════════════════════

/**
 * Q14 — THE TWO TIMEOUT OUTCOMES, KEPT APART.
 *
 * Different label, different tone, different icon, different copy. `mine` flips
 * the DELIVERY_TIMEOUT copy from third person to second, because "an editor
 * missed this" and "you missed this" are not the same message.
 */
const LAPSE_META: Record<
  string,
  {
    label: string;
    tone: string;
    icon: typeof Clock;
    note: (r: EditorRequestDto) => string;
  }
> = {
  CLAIM_TIMEOUT: {
    label: "Expired — nobody claimed it",
    tone: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    icon: Hourglass,
    note: () =>
      "This sat in the pool until its claim window ran out. No editor took it, and the creator was refunded.",
  },
  DELIVERY_TIMEOUT: {
    label: "Dropped — claimed, never delivered",
    tone: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
    icon: UserX,
    note: (r) =>
      r.mine
        ? "You claimed this and the delivery window ran out before it came back. It was cancelled and the creator was refunded."
        : "An editor claimed this and the delivery window ran out. It was cancelled and the creator was refunded.",
  },
};

const FALLBACK_LAPSE = {
  label: "Cancelled",
  tone: "border-zinc-500/30 bg-zinc-500/10 text-zinc-600 dark:text-zinc-300",
  icon: AlertTriangle,
  note: () => "This request was cancelled.",
};

export function EditorMarketplaceBoard({
  queue,
  loading = false,
  loadError = null,
  onClaim,
  onDeliver,
  onRefresh,
  now,
}: EditorMarketplaceBoardProps) {
  const clock = now ?? new Date();
  const [rowState, setRowState] = useState<
    Record<string, { busy?: boolean; error?: string; lost?: boolean; done?: boolean }>
  >({});

  const setRow = useCallback(
    (id: string, patch: Partial<{ busy: boolean; error: string; lost: boolean; done: boolean }>) =>
      setRowState((s) => ({ ...s, [id]: { ...s[id], ...patch } })),
    [],
  );

  const claim = useCallback(
    async (id: string) => {
      if (!onClaim) return;
      setRow(id, { busy: true, error: undefined, lost: false });
      try {
        const res = await onClaim(id);
        if (res.ok) {
          onRefresh?.();
          return;
        }
        // 409 is the RACE, not a fault. It gets its own neutral treatment.
        if (res.status === 409) setRow(id, { lost: true });
        else setRow(id, { error: res.error ?? "Could not claim this job." });
      } finally {
        setRow(id, { busy: false });
      }
    },
    [onClaim, onRefresh, setRow],
  );

  const deliver = useCallback(
    async (id: string, file: File, note: string | null) => {
      if (!onDeliver) return;
      setRow(id, { busy: true, error: undefined });
      try {
        const res = await onDeliver(id, file, note);
        if (res.ok) {
          setRow(id, { done: true });
          onRefresh?.();
          return;
        }
        setRow(id, { error: res.error ?? "Could not deliver this job." });
      } finally {
        setRow(id, { busy: false });
      }
    },
    [onDeliver, onRefresh, setRow],
  );

  if (loading) {
    return (
      <div
        data-testid="editor-marketplace-loading"
        className="flex min-h-[40vh] items-center justify-center"
      >
        <RippleLoader variant="inline" hideLabel label="Loading the marketplace" size={28} />
      </div>
    );
  }

  const scope = queue?.scope;
  const available = queue?.available ?? [];
  const claimed = queue?.claimed ?? [];
  const delivered = queue?.delivered ?? [];
  const lapsed = queue?.lapsed ?? [];

  return (
    <div
      data-testid="editor-marketplace"
      className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-[var(--foreground)]">
            Editing marketplace
          </h1>
          <p className="mt-1 max-w-xl text-sm text-[var(--muted-foreground)]">
            Every request here is open to all editors in your scope. The first
            editor to claim a job owns it — then upload the finished cut here to
            deliver it.
          </p>
        </div>
        {scope && <ScopeBadge scope={scope} />}
      </header>

      {loadError && (
        <div
          data-testid="editor-marketplace-error"
          className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Q15 — an editor who was never granted marketplace access, or was
          switched off, reaches nothing. Say WHY, and say who can change it:
          "Editors should only be added in admin." A bare empty list here reads
          as "the marketplace is broken". */}
      {scope && !scope.active ? (
        <InactiveScopeCard />
      ) : (
        <>
          <Section
            testId="editor-marketplace-available"
            title="Open jobs"
            count={available.length}
            emptyIcon={Inbox}
            emptyText="No open jobs right now. New requests appear here the moment a creator sends one."
          >
            {available.map((r) => (
              <PoolRow
                key={r.id}
                request={r}
                now={clock}
                state={rowState[r.id] ?? {}}
                onClaim={() => claim(r.id)}
                claimable={Boolean(onClaim)}
              />
            ))}
          </Section>

          <Section
            testId="editor-marketplace-claimed"
            title="Your active jobs"
            count={claimed.length}
            emptyIcon={FileVideo}
            emptyText="You have not claimed anything yet. Claim a job above to start editing."
          >
            {claimed.map((r) => (
              <ClaimedRow
                key={r.id}
                request={r}
                now={clock}
                state={rowState[r.id] ?? {}}
                onDeliver={(file, note) => deliver(r.id, file, note)}
                deliverable={Boolean(onDeliver)}
              />
            ))}
          </Section>

          {delivered.length > 0 && (
            <Section
              testId="editor-marketplace-delivered"
              title="Delivered by you"
              count={delivered.length}
              emptyIcon={CheckCircle2}
              emptyText=""
            >
              {delivered.map((r) => (
                <DeliveredRow key={r.id} request={r} />
              ))}
            </Section>
          )}

          {lapsed.length > 0 && (
            <Section
              testId="editor-marketplace-lapsed"
              title="Lapsed in the last 7 days"
              count={lapsed.length}
              emptyIcon={Clock}
              emptyText=""
              subtitle="Jobs the pool did not complete. Two different things happen here, and they are not the same problem."
            >
              {lapsed.map((r) => (
                <LapsedRow key={r.id} request={r} />
              ))}
            </Section>
          )}
        </>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// SHELL PIECES
// ═══════════════════════════════════════════════════════════════════════════

function ScopeBadge({ scope }: { scope: EditorScopeDto }) {
  if (!scope.active) {
    return (
      <span
        data-testid="editor-scope-badge"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-zinc-500/30 bg-zinc-500/10 px-3 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300"
      >
        <ShieldAlert className="h-3.5 w-3.5" /> No marketplace access
      </span>
    );
  }
  return (
    <span
      data-testid="editor-scope-badge"
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium",
        scope.globalScope
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          : "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300",
      )}
    >
      {scope.globalScope ? (
        <>
          <Globe className="h-3.5 w-3.5" /> Editing for all of Ripple
        </>
      ) : (
        <>
          <Layers className="h-3.5 w-3.5" /> Editing for your brand
        </>
      )}
    </span>
  );
}

function InactiveScopeCard() {
  return (
    <div
      data-testid="editor-marketplace-inactive"
      className="surface-card flex flex-col gap-2 rounded-2xl p-6"
    >
      <div className="flex items-center gap-2 text-[var(--foreground)]">
        <ShieldAlert className="h-5 w-5 text-amber-500" />
        <h2 className="text-base font-semibold">
          You are not in the editing marketplace yet
        </h2>
      </div>
      <p className="text-sm text-[var(--muted-foreground)]">
        Marketplace access is granted by a Ripple admin, not requested from here.
        Your existing per-creator editing work is unaffected — only the shared
        request pool is gated.
      </p>
    </div>
  );
}

function Section({
  testId,
  title,
  subtitle,
  count,
  emptyIcon: EmptyIcon,
  emptyText,
  children,
}: {
  testId: string;
  title: string;
  subtitle?: string;
  count: number;
  emptyIcon: typeof Inbox;
  emptyText: string;
  children: React.ReactNode;
}) {
  return (
    <section data-testid={testId} className="flex flex-col gap-3">
      <div>
        <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted-foreground)]">
          {title} ({count})
        </h2>
        {subtitle && (
          <p className="mt-1 text-xs text-[var(--muted-foreground)]">{subtitle}</p>
        )}
      </div>
      {count === 0 && emptyText ? (
        <div className="surface-card flex items-center gap-3 rounded-2xl p-5 text-sm text-[var(--muted-foreground)]">
          <EmptyIcon className="h-5 w-5 shrink-0" />
          <span>{emptyText}</span>
        </div>
      ) : (
        children
      )}
    </section>
  );
}

function RowShell({
  children,
  className,
  testId,
}: {
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className={cn(
        "surface-card flex flex-col gap-3 rounded-2xl p-4 sm:p-5",
        className,
      )}
    >
      {children}
    </div>
  );
}

function RequestHeading({ request }: { request: EditorRequestDto }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-sm font-semibold text-[var(--foreground)]">
        {request.title || request.caption || "Untitled edit request"}
      </p>
      <p className="mt-0.5 truncate text-xs text-[var(--muted-foreground)]">
        {request.creatorName ?? "A Ripple creator"}
        {request.assetCount > 0
          ? ` · ${request.assetCount} ingredient${request.assetCount === 1 ? "" : "s"}`
          : " · no ingredients attached"}
      </p>
    </div>
  );
}

function ReferenceLink({ request }: { request: EditorRequestDto }) {
  const href = /^https?:\/\//i.test(request.referenceVideoId)
    ? request.referenceVideoId
    : null;
  // Q12.3 makes the reference video a HARD precondition on the creator's side,
  // so every row has one and it is the single most useful thing an editor opens
  // first. It is given first-class placement, not buried in a details drawer.
  //
  // ⚠️ COLOURED WITH `--color-primary`, NOT `--accent`. `--accent` is a SURFACE
  // token (`--accent: var(--surface-hover)` in app/globals.css:29), so
  // `text-[var(--accent)]` paints link text in the hover-background colour —
  // near-invisible in BOTH themes. Caught in the visual capture. The same
  // mistake existed in `EditorQueueView.tsx` (the rugc-code badge and its own
  // Reference video link) and is now fixed there too, with a visual harness at
  // /review/harness/editor-queue proving both themes.
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      data-testid="editor-request-reference"
      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] hover:underline"
    >
      <ExternalLink className="h-3.5 w-3.5" /> Reference video
    </a>
  ) : (
    <span
      data-testid="editor-request-reference"
      className="inline-flex items-center gap-1 text-xs text-[var(--muted-foreground)]"
    >
      <Paperclip className="h-3.5 w-3.5" /> Reference: {request.referenceVideoId}
    </span>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// ROWS
// ═══════════════════════════════════════════════════════════════════════════

function PoolRow({
  request,
  now,
  state,
  onClaim,
  claimable,
}: {
  request: EditorRequestDto;
  now: Date;
  state: { busy?: boolean; error?: string; lost?: boolean };
  onClaim: () => void;
  claimable: boolean;
}) {
  const remaining = msUntil(request.claimDeadlineAt, now);
  return (
    <RowShell testId="editor-pool-row">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RequestHeading request={request} />
        <Button
          type="button"
          size="sm"
          onClick={onClaim}
          disabled={!claimable || state.busy || state.lost}
          data-testid="editor-claim-button"
          className="shrink-0"
        >
          {state.busy ? (
            <span className="inline-flex items-center gap-2">
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label="Claiming"
                size={14}
              />
              Claiming…
            </span>
          ) : (
            "Claim this job"
          )}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <ReferenceLink request={request} />
        <span
          data-testid="editor-claim-deadline"
          className={cn(
            "inline-flex items-center gap-1 text-xs",
            remaining !== null && remaining < 4 * 3600_000
              ? "font-medium text-amber-600 dark:text-amber-300"
              : "text-[var(--muted-foreground)]",
          )}
        >
          <Clock className="h-3.5 w-3.5" />
          {remaining === null
            ? "Claim window unknown"
            : remaining <= 0
              ? "Claim window closed — this is about to expire"
              : `${formatDuration(remaining)} left to claim`}
        </span>
        {request.reclaimCount > 0 && (
          <span
            data-testid="editor-reoffered-badge"
            className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-xs font-medium text-rose-700 dark:text-rose-300"
          >
            <RotateCcw className="h-3 w-3" /> Back in the pool — a previous editor
            didn&apos;t deliver
          </span>
        )}
      </div>

      {request.notes && (
        <p className="line-clamp-3 whitespace-pre-wrap rounded-lg bg-[var(--muted)]/40 px-3 py-2 text-xs text-[var(--muted-foreground)]">
          {request.notes}
        </p>
      )}

      {/* The RACE, rendered as a normal outcome. */}
      {state.lost && (
        <p
          data-testid="editor-claim-lost"
          className="inline-flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]"
        >
          <Inbox className="h-3.5 w-3.5" /> Another editor claimed this one first.
        </p>
      )}
      {state.error && <RowError message={state.error} />}
    </RowShell>
  );
}

function ClaimedRow({
  request,
  now,
  state,
  onDeliver,
  deliverable,
}: {
  request: EditorRequestDto;
  now: Date;
  state: { busy?: boolean; error?: string; done?: boolean };
  onDeliver: (file: File, note: string | null) => void;
  deliverable: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const remaining = useMemo(
    () => msUntil(request.deliveryDeadlineAt, now),
    [request.deliveryDeadlineAt, now],
  );
  const overdue = remaining !== null && remaining <= 0;

  return (
    <RowShell testId="editor-claimed-row">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RequestHeading request={request} />
        <span
          data-testid="editor-delivery-deadline"
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium",
            overdue
              ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
              : "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300",
          )}
        >
          <Clock className="h-3.5 w-3.5" />
          {remaining === null
            ? "In progress"
            : overdue
              ? "Past due — this returns to the pool"
              : `${formatDuration(remaining)} to deliver`}
        </span>
      </div>

      <ReferenceLink request={request} />

      {state.done ? (
        <p
          data-testid="editor-deliver-done"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-300"
        >
          <CheckCircle2 className="h-4 w-4" /> Delivered. The creator has been
          notified.
        </p>
      ) : (
        <div
          data-testid="editor-deliver-form"
          className="flex flex-col gap-2 rounded-xl border border-[var(--border)] p-3"
        >
          <label className="text-xs font-medium text-[var(--foreground)]">
            Deliver the finished cut
          </label>
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            data-testid="editor-deliver-file"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-xs text-[var(--muted-foreground)] file:mr-3 file:rounded-lg file:border-0 file:bg-[var(--muted)] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-[var(--foreground)]"
          />
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note for the creator (versions, hook choices…)"
            data-testid="editor-deliver-note"
            className="w-full resize-none rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)]"
          />
          <div className="flex items-center justify-end">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="editor-deliver-button"
              disabled={!deliverable || !file || state.busy}
              onClick={() => file && onDeliver(file, note.trim() || null)}
            >
              {state.busy ? (
                <span className="inline-flex items-center gap-2">
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    label="Delivering"
                    size={14}
                  />
                  Uploading…
                </span>
              ) : (
                <span className="inline-flex items-center gap-2">
                  <Upload className="h-3.5 w-3.5" /> Deliver
                </span>
              )}
            </Button>
          </div>
        </div>
      )}

      {state.error && <RowError message={state.error} />}
    </RowShell>
  );
}

function DeliveredRow({ request }: { request: EditorRequestDto }) {
  return (
    <RowShell testId="editor-delivered-row">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RequestHeading request={request} />
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {request.deliveredAt
            ? `Delivered ${shortDate(request.deliveredAt)}`
            : "Delivered"}
        </span>
      </div>
      {request.deliveryNote && (
        <p className="whitespace-pre-wrap text-xs text-[var(--muted-foreground)]">
          <span className="font-medium text-[var(--foreground)]">Your note: </span>
          {request.deliveryNote}
        </p>
      )}
    </RowShell>
  );
}

/**
 * Q14 — THE ROW THAT MUST NOT BE GREY.
 *
 * `cancelReason` selects the whole presentation, so the two outcomes are
 * physically incapable of rendering identically: different badge text, tone,
 * icon and body copy, plus a "This was your claim" marker when `mine`.
 */
function LapsedRow({ request }: { request: EditorRequestDto }) {
  const meta =
    (request.cancelReason && LAPSE_META[request.cancelReason]) || FALLBACK_LAPSE;
  const Icon = meta.icon;
  return (
    <RowShell
      testId="editor-lapsed-row"
      className={cn("border", meta.tone.split(" ")[0])}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RequestHeading request={request} />
        <span
          data-testid="editor-lapse-badge"
          data-lapse-reason={request.cancelReason ?? "UNKNOWN"}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium",
            meta.tone,
          )}
        >
          <Icon className="h-3.5 w-3.5" /> {meta.label}
        </span>
      </div>
      <p
        data-testid="editor-lapse-note"
        className="text-xs text-[var(--muted-foreground)]"
      >
        {meta.note(request)}
      </p>
      {request.mine && request.cancelReason === "DELIVERY_TIMEOUT" && (
        <p
          data-testid="editor-lapse-mine"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-300"
        >
          <UserX className="h-3.5 w-3.5" /> This was your claim.
        </p>
      )}
    </RowShell>
  );
}

function RowError({ message }: { message: string }) {
  return (
    <p
      data-testid="editor-row-error"
      className="inline-flex items-start gap-1.5 text-xs text-red-600 dark:text-red-300"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {message}
    </p>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// FORMATTING
// ═══════════════════════════════════════════════════════════════════════════

function msUntil(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return t - now.getTime();
}

/** `36h` / `4h 20m` / `18m`. Deliberately coarse — a to-the-second countdown on
 *  a 24-hour window is noise, and it would make every screenshot non-reproducible. */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
