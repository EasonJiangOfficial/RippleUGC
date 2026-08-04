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
 *
 * ═══ V2.1 (Signal · Grid · Klein) ══════════════════════════════════════════
 * This file carried the largest off-brand colour surface in the editor tree —
 * amber, rose, emerald, violet, blue and zinc pills, all `rounded-full`, none
 * of them a token. Every one is now a STATUS TOKEN rendered typographically:
 * a square-edged tag with a 1px current-colour border and a transparent fill,
 * or a 7px square dot plus a micro-caps mono label. Deadlines are figures, so
 * they are mono and tabular. Radius is 0 (`--radius`) throughout — the pills
 * are gone, and depth is the hairline, never a shadow.
 *
 * `LAPSE_META` used to pack four Tailwind classes into one `tone` string that
 * the row then re-parsed with `.split(" ")[0]` to recover a border colour.
 * That is now two named fields, so the row edge and the tag colour are
 * declared rather than reconstructed.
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
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";

/**
 * Tag: 1px current-colour border, 2px radius, transparent fill, mono caps.
 *
 * ⚠️ NO `shrink-0`, and `max-w-full` on purpose. These tags live in
 * `flex-wrap justify-between` rows next to a `min-w-0` heading, and several of
 * their labels are full sentences ("Past due — this returns to the pool",
 * "Dropped — claimed, never delivered"). With `shrink-0` the tag held its
 * max-content width and ran straight off the right edge of the card at 390px —
 * the page did not scroll sideways, the label was simply cut in half. Letting
 * it shrink makes it wrap inside its own border instead.
 */
const TAG =
  "inline-flex max-w-full items-center gap-1.5 rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase";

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
    /** Tag + icon colour. */
    text: string;
    /** The row's 2px status edge — declared, not parsed back out of `text`.
     *  ⚠️ It MUST be an inset box-shadow, not a `border-l-2`: `.surface-card`
     *  sets the `border` SHORTHAND and lives in the same `@layer utilities` as
     *  Tailwind's border utilities, later in source order, so it overwrites any
     *  `border-l-*` a caller adds. Measured: a `border-l-2` row computes
     *  `border-left: 1px solid rgba(27,42,74,0.14)` — the status edge silently
     *  does not paint. The inset edge is the spec's own idiom anyway (§ Tables:
     *  "selection = sel tint + `inset 2px 0 0` accent edge"). */
    edge: string;
    icon: typeof Clock;
    note: (r: EditorRequestDto) => string;
  }
> = {
  // warn — Day #8A5A00 5.43:1, Night #E2C14B 11.34:1.
  CLAIM_TIMEOUT: {
    label: "Expired — nobody claimed it",
    text: "text-[var(--color-warning)]",
    edge: "shadow-[inset_2px_0_0_var(--color-warning)]",
    icon: Hourglass,
    note: () =>
      "This sat in the pool until its claim window ran out. No editor took it, and the creator was refunded.",
  },
  // danger — Day #BE123C 5.76:1, Night #F26D7E 6.89:1.
  DELIVERY_TIMEOUT: {
    label: "Dropped — claimed, never delivered",
    text: "text-[var(--color-danger)]",
    edge: "shadow-[inset_2px_0_0_var(--color-danger)]",
    icon: UserX,
    note: (r) =>
      r.mine
        ? "You claimed this and the delivery window ran out before it came back. It was cancelled and the creator was refunded."
        : "An editor claimed this and the delivery window ran out. It was cancelled and the creator was refunded.",
  },
};

const FALLBACK_LAPSE = {
  label: "Cancelled",
  text: "text-themed-dim",
  edge: "shadow-[inset_2px_0_0_var(--border-strong)]",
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
      <PageHeader
        title="Editing marketplace"
        description="Every request here is open to all editors in your scope. The first editor to claim a job owns it — then upload the finished cut here to deliver it."
        actions={scope ? <ScopeBadge scope={scope} /> : undefined}
      />

      {loadError && (
        <div
          data-testid="editor-marketplace-error"
          className="flex items-start gap-2 border border-[var(--color-danger)] px-4 py-3 text-body-sm text-[var(--color-danger)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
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
          {/* The pool's empty state is this page's ONE poster moment (the
              near-black display surface). "You have not claimed anything" is
              deliberately NOT one — it is a normal working status for an editor
              between jobs, and stacking two display panels would spend the
              poster twice on the same screen. */}
          <Section
            testId="editor-marketplace-available"
            title="Open jobs"
            count={available.length}
            emptyIcon={Inbox}
            // Same sentence as before, split across the display headline and
            // its shielded body plate — the surface changed, the words did not,
            // so the "an empty pool explains itself" test still reads it.
            emptyTitle="No open jobs right now"
            emptyText="New requests appear here the moment a creator sends one — and the first editor to claim one owns it."
            emptyIsPoster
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
      <span data-testid="editor-scope-badge" className={cn(TAG, "text-themed-dim")}>
        <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" /> No marketplace access
      </span>
    );
  }
  return (
    // Global scope is the ok token, brand scope is Klein: a scope is a FACT
    // about where you can work, so it stays typographic in both cases.
    <span
      data-testid="editor-scope-badge"
      className={cn(
        TAG,
        scope.globalScope
          ? "text-[var(--color-success)]"
          : "text-[var(--color-primary)]",
      )}
    >
      {scope.globalScope ? (
        <>
          <Globe className="h-3.5 w-3.5" aria-hidden="true" /> Editing for all of Ripple
        </>
      ) : (
        <>
          <Layers className="h-3.5 w-3.5" aria-hidden="true" /> Editing for your brand
        </>
      )}
    </span>
  );
}

function InactiveScopeCard() {
  return (
    <div
      data-testid="editor-marketplace-inactive"
      className="surface-card flex flex-col gap-2 p-6 shadow-[inset_2px_0_0_var(--color-warning)]"
    >
      <div className="flex items-center gap-2 text-themed">
        <ShieldAlert
          className="h-5 w-5 shrink-0 text-[var(--color-warning)]"
          aria-hidden="true"
        />
        <h2 className="text-heading-3">
          You are not in the editing marketplace yet
        </h2>
      </div>
      <p className="max-w-2xl text-body-sm text-themed-muted">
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
  emptyTitle,
  emptyIsPoster = false,
  children,
}: {
  testId: string;
  title: string;
  subtitle?: string;
  count: number;
  emptyIcon: typeof Inbox;
  emptyText: string;
  /** Headline for the poster empty state. Defaults to the section title, which
   *  only reads correctly when the title is already a negation. */
  emptyTitle?: string;
  /** Render the empty state as the display surface rather than a quiet card.
   *  At most ONE section per page may set this — see the call site. */
  emptyIsPoster?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section data-testid={testId} className="flex flex-col gap-3">
      <div>
        <h2 className="font-mono text-micro uppercase text-themed-muted">
          {title} <span className="tabular-nums">({count})</span>
        </h2>
        {subtitle && (
          <p className="mt-1.5 max-w-2xl text-body-sm text-themed-muted">{subtitle}</p>
        )}
      </div>
      {count === 0 && emptyText ? (
        emptyIsPoster ? (
          <EmptyState
            icon={EmptyIcon}
            title={emptyTitle ?? title}
            description={emptyText}
          />
        ) : (
          <div className="surface-card flex items-center gap-3 p-5 text-body-sm text-themed-muted">
            <EmptyIcon className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{emptyText}</span>
          </div>
        )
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
      className={cn("surface-card flex flex-col gap-3 p-4 sm:p-5", className)}
    >
      {children}
    </div>
  );
}

function RequestHeading({ request }: { request: EditorRequestDto }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-body-sm font-medium text-themed">
        {request.title || request.caption || "Untitled edit request"}
      </p>
      <p className="mt-1 truncate text-body-sm text-themed-muted">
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
      className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-primary)] hover:underline"
    >
      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Reference video
    </a>
  ) : (
    <span
      data-testid="editor-request-reference"
      className="inline-flex items-center gap-1.5 text-body-sm text-themed-muted"
    >
      <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
      Reference: <span className="font-mono">{request.referenceVideoId}</span>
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
        {/* A countdown is a figure: mono, tabular. Under four hours it takes
            the warn token (Day #8A5A00 5.43:1 / Night #E2C14B 11.34:1) — the
            colour is the alarm, the shape never changes. */}
        <span
          data-testid="editor-claim-deadline"
          className={cn(
            "inline-flex items-center gap-1.5 font-mono text-micro uppercase tabular-nums",
            remaining !== null && remaining < 4 * 3600_000
              ? "text-[var(--color-warning)]"
              : "text-themed-muted",
          )}
        >
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {remaining === null
            ? "Claim window unknown"
            : remaining <= 0
              ? "Claim window closed — this is about to expire"
              : `${formatDuration(remaining)} left to claim`}
        </span>
        {request.reclaimCount > 0 && (
          <span
            data-testid="editor-reoffered-badge"
            className={cn(TAG, "text-[var(--color-danger)]")}
          >
            <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" /> Back in the
            pool — a previous editor didn&apos;t deliver
          </span>
        )}
      </div>

      {request.notes && (
        <p className="surface-secondary line-clamp-3 whitespace-pre-wrap px-3 py-2 text-body-sm text-themed-muted">
          {request.notes}
        </p>
      )}

      {/* The RACE, rendered as a normal outcome. */}
      {state.lost && (
        <p
          data-testid="editor-claim-lost"
          className="inline-flex items-center gap-1.5 text-body-sm text-themed-muted"
        >
          <Inbox className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> Another editor
          claimed this one first.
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
        {/* The delivery clock was a violet pill, the only violet in the app and
            not a token at all. It is now the same typographic status as the
            claim clock: Klein while it runs, danger once it is past due. */}
        <span
          data-testid="editor-delivery-deadline"
          className={cn(
            TAG,
            "tabular-nums",
            overdue ? "text-[var(--color-danger)]" : "text-[var(--color-primary)]",
          )}
        >
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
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
          className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-success)]"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> Delivered.
          The creator has been notified.
        </p>
      ) : (
        <div
          data-testid="editor-deliver-form"
          className="flex flex-col gap-2 border border-[var(--hairline)] p-3"
        >
          <label className="font-mono text-micro uppercase text-themed-muted">
            Deliver the finished cut
          </label>
          {/* The file button is a hard-edged secondary control, not a filled
              chip: 1px load-bearing border (3.4:1+), radius 0, no fill. */}
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            data-testid="editor-deliver-file"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-body-sm text-themed-muted file:mr-3 file:rounded-none file:border file:border-[var(--border-strong)] file:bg-transparent file:px-3 file:py-1.5 file:text-body-sm file:font-medium file:text-themed"
          />
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note for the creator (versions, hook choices…)"
            data-testid="editor-deliver-note"
            className="glass-input w-full resize-none px-3 py-2 text-body-sm"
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
        <span className={cn(TAG, "tabular-nums text-[var(--color-success)]")}>
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {request.deliveredAt
            ? `Delivered ${shortDate(request.deliveredAt)}`
            : "Delivered"}
        </span>
      </div>
      {request.deliveryNote && (
        <p className="whitespace-pre-wrap text-body-sm text-themed-muted">
          <span className="font-mono text-micro uppercase text-themed">Your note: </span>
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
    // The 2px inset edge is what a lapsed row wears instead of a tinted fill —
    // depth is structural in V2.1, and a wash behind body copy costs contrast.
    <RowShell testId="editor-lapsed-row" className={meta.edge}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RequestHeading request={request} />
        <span
          data-testid="editor-lapse-badge"
          data-lapse-reason={request.cancelReason ?? "UNKNOWN"}
          className={cn(TAG, meta.text)}
        >
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {meta.label}
        </span>
      </div>
      <p data-testid="editor-lapse-note" className="text-body-sm text-themed-muted">
        {meta.note(request)}
      </p>
      {request.mine && request.cancelReason === "DELIVERY_TIMEOUT" && (
        <p
          data-testid="editor-lapse-mine"
          className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-danger)]"
        >
          <UserX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> This was your
          claim.
        </p>
      )}
    </RowShell>
  );
}

function RowError({ message }: { message: string }) {
  return (
    <p
      data-testid="editor-row-error"
      className="inline-flex items-start gap-1.5 text-body-sm text-[var(--color-danger)]"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{" "}
      {message}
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
