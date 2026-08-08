"use client";

/**
 * components/editor/EditorMarketplaceBoard.tsx — THE EDITOR HALF OF Q12.
 *
 * Owner, Q12.2, verbatim: "editors on their dashboard get video requests that
 * they can take. Whoever takes it first gets their request and then it's their
 * job to work on the video. The video is sent to all the editors and whoever
 * takes the job is the one that actually does the editing."
 *
 * The creator half shipped first — as a standalone /editing board, and since
 * the owner's 2026-08-08 reversal as the planner row slideout's editing section
 * (`components/editing/PostEditRequestPanel.tsx`).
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
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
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

/**
 * The cap used ONLY when the server did not send one.
 *
 * ⚠️ NOT a second source of truth for the number 6 — it is deliberately used to
 * build a FULL, at-capacity fallback (`activeClaims === maxActiveClaims`), so
 * the value it holds changes nothing about what the board allows. Every real
 * render uses `queue.capacity`, which lib/editor/capacity.ts computed. Keeping
 * the component free of a live literal is what stops the client control drifting
 * more permissive than the server gate.
 */
const DEFAULT_MAX_ACTIVE_CLAIMS = 6;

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
  /**
   * When the CREATOR has this planned to go live (owner, 2026-08-08: *"for jobs
   * editors should be able to see when the creator has it scheduled"*).
   *
   * A UTC instant, or `null`. ⚠️ `null` is the COMMON case and means "the
   * creator has not scheduled this", never "unknown" and never "now": a request
   * raised from the old standalone board has no planner row at all, and the
   * link is cleared if the post is deleted. It is rendered as its own sentence,
   * not as a missing or defaulted clock.
   */
  scheduledAt: string | null;
}

/**
 * ═══ THE 6-JOB CAP, AS THE SERVER COUNTS IT ════════════════════════════════
 * Owner, 2026-08-08: *"editors cant have more than 6 jobs active in their
 * queue."*
 *
 * ⚠️ THIS IS NOT `claimed.length` AND MUST NEVER BE REPLACED BY IT. The
 * `claimed` bucket is scope-filtered and page-capped; the cap counts every
 * CLAIMED row with this editor's id on it (lib/editor/capacity.ts). The local
 * tally is therefore the MORE PERMISSIVE of the two, and a client control that
 * is more permissive than its server is a bug this repo has already shipped
 * once.
 */
export interface EditorCapacityDto {
  activeClaims: number;
  maxActiveClaims: number;
  atCapacity: boolean;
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
  capacity: EditorCapacityDto;
}

export type ActionResult = {
  ok: boolean;
  status?: number;
  error?: string;
  /**
   * The SERVER's machine-readable refusal (`lib/editor/requests.ts`
   * CLAIM_REFUSAL). Parsing the prose to tell a cap refusal from a lost race is
   * how a UI silently stops matching its server, so the reason is carried
   * through unchanged.
   */
  reason?: string;
  /** Present on an AT_CAPACITY refusal, and on a successful claim. */
  activeClaims?: number;
  maxActiveClaims?: number;
};

/**
 * One downloadable ingredient, as `GET /api/editor/requests/[id]/assets`
 * returns it.
 *
 * ⚠️ NO `storagePath`. The editor gets a five-minute capability for the BYTES,
 * never the durable key — same discipline that reduces `deliveredAssetPath` to
 * `hasDelivery` on the row above.
 */
export interface EditorAssetDto {
  id: string;
  /** IMAGE | VIDEO | AUDIO. */
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  /** `null` when THIS ONE object could not be signed. The others still work. */
  url: string | null;
  unavailableReason: "SIGN_FAILED" | "BAD_PATH" | null;
}

export interface EditorAssetBundleDto {
  editRequestId: string;
  assets: EditorAssetDto[];
  /** Told to the editor rather than left to surprise them. */
  expiresInSeconds: number;
}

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
  /**
   * Mint download links for one request's ingredients (owner: *"on the editor
   * side when they take the job they should be able to download all the
   * assets"*).
   *
   * ON DEMAND, never eagerly with the queue. Presigned URLs are short-lived
   * BEARER TOKENS: minting one for every asset of every claimed job on every
   * page load would hand out dozens of live capabilities the editor never
   * clicked, and they would be stale by the time they did. The editor asks,
   * then they are minted.
   */
  onLoadAssets?: (id: string) => Promise<EditorAssetBundleDto | null>;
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
  // warn — Day #8A5A00 5.68:1, Night #E2C14B 11.34:1.
  CLAIM_TIMEOUT: {
    label: "Expired — nobody claimed it",
    text: "text-[var(--color-warning)]",
    edge: "shadow-[inset_2px_0_0_var(--color-warning)]",
    icon: Hourglass,
    note: () =>
      "This sat in the pool until its claim window ran out. No editor took it, and the creator was refunded.",
  },
  // danger — Day #BE123C 6.02:1, Night #F26D7E 6.89:1.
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

// ═══════════════════════════════════════════════════════════════════════════
// THE TWO CLOCKS — "how much time do I have to edit it?"
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ═══ WHICH DEADLINE ACTUALLY BINDS ═════════════════════════════════════════
 * Owner, 2026-08-08: *"it should tell them how much time they have to edit
 * it."* There are up to TWO answers and they can disagree, so this picks the
 * one that binds — the EARLIER — and names it.
 *
 *   SLA        `deliveryDeadlineAt` = claim time + 72h. Miss it and the Q14
 *              sweep takes the job back (lib/editor/request-sweep.ts). Only
 *              exists once the job is CLAIMED.
 *   SCHEDULED  `scheduledAt` = when the creator wants the post live. Exists
 *              only when the request was raised from a planner row.
 *
 * ⚠️ MISSING `scheduledAt` IS NOT THE SAME KIND OF EVENT AS MISSING THE SLA,
 * AND THE COPY IS REQUIRED TO SAY SO. A sibling lane's edit gates HOLD a post
 * whose edit has not landed rather than publishing it late, and the creator is
 * then asked to pick a new time. So a late-but-delivered edit costs the creator
 * a reschedule, not the video — telling an editor the work is "lost" at
 * `scheduledAt` would be false, and would make them abandon a job still worth
 * finishing. Hence "the creator wants this live by X", never "expires X".
 *
 * ⚠️ AND THE SLA IS NOT CLAMPED TO `scheduledAt`. That was considered and
 * REJECTED: clamping would make the sweep yank a job whose post time is two
 * hours out, burn its one reclaim on a window nobody can fill, and cancel +
 * refund a request the creator could still have used after a reschedule. The
 * divergence is surfaced, not legislated away. See the report.
 *
 * PURE — `now` is a parameter, so a screenshot and a test are deterministic.
 */
export type BindingClock = "SLA" | "SCHEDULED" | null;

export interface DeadlineView {
  /** The earlier live clock, as an ISO string. `null` when neither exists. */
  bindingIso: string | null;
  binding: BindingClock;
  /** ms until the binding clock. Negative ⇒ past. `null` when none. */
  remainingMs: number | null;
  /** TRUE ⇒ the two clocks exist and the creator's is the tighter one. */
  scheduleIsTighter: boolean;
}

export function deriveDeadlines(
  request: Pick<EditorRequestDto, "deliveryDeadlineAt" | "scheduledAt">,
  now: Date,
): DeadlineView {
  const sla = toTime(request.deliveryDeadlineAt);
  const sched = toTime(request.scheduledAt);

  if (sla === null && sched === null) {
    return {
      bindingIso: null,
      binding: null,
      remainingMs: null,
      scheduleIsTighter: false,
    };
  }
  // Only one clock exists — it binds by default.
  if (sla === null) {
    return {
      bindingIso: request.scheduledAt,
      binding: "SCHEDULED",
      remainingMs: sched! - now.getTime(),
      scheduleIsTighter: false,
    };
  }
  if (sched === null) {
    return {
      bindingIso: request.deliveryDeadlineAt,
      binding: "SLA",
      remainingMs: sla - now.getTime(),
      scheduleIsTighter: false,
    };
  }
  // Both exist. The EARLIER one binds.
  const scheduleIsTighter = sched < sla;
  return {
    bindingIso: scheduleIsTighter ? request.scheduledAt : request.deliveryDeadlineAt,
    binding: scheduleIsTighter ? "SCHEDULED" : "SLA",
    remainingMs: (scheduleIsTighter ? sched : sla) - now.getTime(),
    scheduleIsTighter,
  };
}

function toTime(iso: string | null): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

export function EditorMarketplaceBoard({
  queue,
  loading = false,
  loadError = null,
  onClaim,
  onDeliver,
  onLoadAssets,
  onRefresh,
  now,
}: EditorMarketplaceBoardProps) {
  const clock = now ?? new Date();
  const [rowState, setRowState] = useState<
    Record<
      string,
      { busy?: boolean; error?: string; lost?: boolean; done?: boolean; capped?: boolean }
    >
  >({});

  const setRow = useCallback(
    (
      id: string,
      patch: Partial<{
        busy: boolean;
        error: string;
        lost: boolean;
        done: boolean;
        capped: boolean;
      }>,
    ) => setRowState((s) => ({ ...s, [id]: { ...s[id], ...patch } })),
    [],
  );

  const claim = useCallback(
    async (id: string) => {
      if (!onClaim) return;
      setRow(id, { busy: true, error: undefined, lost: false, capped: false });
      try {
        const res = await onClaim(id);
        if (res.ok) {
          onRefresh?.();
          return;
        }
        // ⚠️ THREE OUTCOMES, THREE TREATMENTS. The cap and the race used to be
        // indistinguishable to this switch, and rendering a hard limit as
        // "someone got there first" would be a lie the editor acts on (they'd
        // try the next row, and the next).
        //
        // 429 = the CAP. Keyed on the server's machine-readable `reason` where
        // it is present, falling back to the status — the status alone is the
        // contract, the reason is the belt.
        if (res.status === 429 || res.reason === "AT_CAPACITY") {
          setRow(id, { capped: true });
          // Refresh so the capacity strip and every Accept control catch up
          // with the count the server just enforced against — the local view
          // was evidently stale, which is how we got here.
          onRefresh?.();
        } else if (res.status === 409) {
          // The RACE, not a fault.
          setRow(id, { lost: true });
        } else {
          setRow(id, { error: res.error ?? "Could not claim this job." });
        }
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
  // ⚠️ THE SERVER'S NUMBER, NOT `claimed.length`. The fallback is a FULL queue,
  // not an empty one: a payload with no `capacity` (an old cached response, a
  // partial failure) must fail CLOSED — refusing a claim the server would have
  // allowed is recoverable by pressing refresh; allowing a seventh job is not.
  const capacity: EditorCapacityDto = queue?.capacity ?? {
    activeClaims: DEFAULT_MAX_ACTIVE_CLAIMS,
    maxActiveClaims: DEFAULT_MAX_ACTIVE_CLAIMS,
    atCapacity: true,
  };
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
          <CapacityStrip capacity={capacity} />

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
                // TWO independent conditions, and they are NOT the same thing:
                // `onClaim` is "this surface can claim at all" (the harness
                // renders without it), `atCapacity` is "you personally may not
                // right now". Collapsing them would lose the reason.
                claimable={Boolean(onClaim)}
                atCapacity={capacity.atCapacity}
                capacity={capacity}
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
                onLoadAssets={onLoadAssets}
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

/**
 * ═══ THE CAP, MADE VISIBLE BEFORE IT IS HIT ════════════════════════════════
 * Owner, 2026-08-08: *"editors cant have more than 6 jobs active in their
 * queue."*
 *
 * A limit an editor only discovers by being refused is a limit that reads as a
 * bug. This is always on screen — it is a plain "2 of 6" while there is
 * headroom and a warn-toned statement once there is none — so the disabled
 * Accept controls below it are already explained by the time they are noticed.
 *
 * ⚠️ EVERY NUMBER HERE COMES FROM THE SERVER. Nothing is derived from the
 * length of the `claimed` list, which is scope-filtered and page-capped and so
 * can legitimately be SMALLER than the count the claim gate enforces against.
 */
function CapacityStrip({ capacity }: { capacity: EditorCapacityDto }) {
  const { activeClaims, maxActiveClaims, atCapacity } = capacity;
  const remaining = Math.max(0, maxActiveClaims - activeClaims);
  return (
    <div
      data-testid="editor-capacity-strip"
      data-at-capacity={atCapacity ? "true" : "false"}
      data-active-claims={activeClaims}
      data-max-active-claims={maxActiveClaims}
      className={cn(
        "surface-card flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3",
        atCapacity && "shadow-[inset_2px_0_0_var(--color-warning)]",
      )}
    >
      <span
        className={cn(
          TAG,
          "tabular-nums",
          atCapacity ? "text-[var(--color-warning)]" : "text-themed-muted",
        )}
      >
        <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {activeClaims} of {maxActiveClaims} active jobs
      </span>
      <p className="min-w-0 text-body-sm text-themed-muted">
        {atCapacity
          ? `You're at the limit of ${maxActiveClaims} active jobs. Deliver one to free a slot — open jobs stay in the pool, but another editor can claim them first.`
          : `You can claim ${remaining} more ${remaining === 1 ? "job" : "jobs"}. Delivered jobs don't count — once you hand a cut back, the slot is free.`}
      </p>
    </div>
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

/**
 * ═══ "WHEN HAS THE CREATOR GOT THIS SCHEDULED?" ════════════════════════════
 * Owner, 2026-08-08, verbatim: *"for jobs editors should be able to see when
 * the creator has it scheduled and it should tell them how much time they have
 * to edit it."*
 *
 * ⚠️ RENDERED IN THE VIEWER'S OWN TIMEZONE, NOT THE CREATOR'S AND NOT UTC. The
 * payload is a UTC instant; `toLocaleString` with NO explicit `timeZone` uses
 * the reader's, which is the only zone an editor can act on without doing
 * arithmetic. The zone NAME is printed alongside it (`timeZoneName: "short"`)
 * so a screenshot, a shared inbox, or a colleague in another country cannot
 * silently misread a bare "2:00 PM". The EMAILS do the opposite (explicit UTC)
 * for the opposite reason: an email has no client-side `Intl` at read time.
 *
 * ⚠️ NO SCHEDULED TIME IS ITS OWN SENTENCE. `scheduledAt` is null for every
 * request raised from the old standalone board and for any whose planner row
 * was deleted — far more often than not — and rendering that as an absent or
 * defaulted clock would read as "unknown", which is a different and wrong
 * claim.
 */
function ScheduledLine({
  request,
  now,
}: {
  request: EditorRequestDto;
  now: Date;
}) {
  const sched = request.scheduledAt ? new Date(request.scheduledAt) : null;
  const valid = sched && !Number.isNaN(sched.getTime()) ? sched : null;

  if (!valid) {
    return (
      <p
        data-testid="editor-scheduled-time"
        data-scheduled="none"
        className="inline-flex items-center gap-1.5 text-body-sm text-themed-muted"
      >
        <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        No scheduled post time yet — the creator hasn&apos;t picked one.
      </p>
    );
  }

  const untilPost = valid.getTime() - now.getTime();
  const past = untilPost <= 0;
  return (
    <p
      data-testid="editor-scheduled-time"
      data-scheduled="set"
      className={cn(
        "inline-flex flex-wrap items-center gap-x-1.5 text-body-sm",
        past ? "text-[var(--color-warning)]" : "text-themed-muted",
      )}
    >
      <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {past ? (
        <>
          Creator had this scheduled for{" "}
          <span className="font-mono tabular-nums">{localInstant(valid)}</span> — that
          time has passed, so the post is held until the edit lands and the creator
          re-times it.
        </>
      ) : (
        <>
          Creator has this scheduled for{" "}
          <span className="font-mono tabular-nums">{localInstant(valid)}</span>
          <span className="text-themed-dim">
            ({formatDuration(untilPost)} from now)
          </span>
        </>
      )}
    </p>
  );
}

/**
 * ═══ THE BINDING CLOCK ON A JOB YOU ALREADY HOLD ═══════════════════════════
 * The SLA and the creator's post time can disagree, and that disagreement is
 * the whole point of showing both: an SLA that runs past the moment the creator
 * wanted to publish invites an editor to deliver at hour 71 work the creator
 * can no longer use on the day they planned.
 *
 * So the EARLIER clock is the headline and the other is stated underneath. The
 * copy for a passed post time is deliberately NOT "expired" — the edit gates
 * HOLD the post rather than publishing it late, so a late delivery costs a
 * reschedule, not the video.
 */
function BindingDeadline({
  request,
  now,
}: {
  request: EditorRequestDto;
  now: Date;
}) {
  const view = deriveDeadlines(request, now);
  if (!view.scheduleIsTighter) return null;
  return (
    <p
      data-testid="editor-binding-deadline"
      data-binding={view.binding ?? "NONE"}
      className="inline-flex items-start gap-1.5 text-body-sm text-[var(--color-warning)]"
    >
      <Hourglass className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      The creator&apos;s post time comes first — aim for that, not the delivery
      deadline. Land it late and the post is held rather than published late.
    </p>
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
  atCapacity,
  capacity,
}: {
  request: EditorRequestDto;
  now: Date;
  state: { busy?: boolean; error?: string; lost?: boolean; capped?: boolean };
  onClaim: () => void;
  claimable: boolean;
  /** THE SERVER's verdict, never a local tally. See `CapacityStrip`. */
  atCapacity: boolean;
  capacity: EditorCapacityDto;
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
          // `atCapacity` joins the disabled set rather than replacing the
          // control, so the row still reads as claimable-later. The server
          // refuses it anyway (429) — this only stops the editor discovering
          // that by being told no.
          disabled={!claimable || atCapacity || state.busy || state.lost}
          data-testid="editor-claim-button"
          data-disabled-reason={
            atCapacity ? "AT_CAPACITY" : state.lost ? "LOST_RACE" : undefined
          }
          title={
            atCapacity
              ? `You're at your limit of ${capacity.maxActiveClaims} active jobs.`
              : undefined
          }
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
            the warn token (Day #8A5A00 5.68:1 / Night #E2C14B 11.34:1) — the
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

      {/* THE CREATOR'S SCHEDULED TIME, ON AN UNCLAIMED JOB. The owner asked for
          it here specifically so an editor can judge BEFORE committing a slot —
          which matters much more now that slots are capped at six. */}
      <ScheduledLine request={request} now={now} />

      {atCapacity && (
        <p
          data-testid="editor-claim-capped"
          className="inline-flex items-start gap-1.5 text-body-sm text-[var(--color-warning)]"
        >
          <Layers className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          You&apos;re holding {capacity.activeClaims} of {capacity.maxActiveClaims}{" "}
          active jobs. Deliver one to claim this.
        </p>
      )}

      {/* The creator's brief, CLAMPED on a pool row: this is a preview to help
          an editor decide whether to take the job, and ten unclamped briefs
          would bury the ten Claim buttons. The FULL text is on the claimed row
          — see `CreatorBrief`. */}
      {request.notes && (
        <p
          data-testid="editor-pool-notes"
          className="surface-secondary line-clamp-3 whitespace-pre-wrap px-3 py-2 text-body-sm text-themed-muted"
        >
          {request.notes}
        </p>
      )}

      {/* THE CAP REFUSAL, RENDERED AS ITSELF. A 429 from the server is NOT the
          409 race below: one says "not right now, and here is why", the other
          says "bad luck, try the next row". Showing either in the red error
          tone used for real failures would teach editors the product is broken
          when it is working exactly as specified. */}
      {state.capped && (
        <p
          data-testid="editor-claim-refused-cap"
          className="inline-flex items-start gap-1.5 text-body-sm text-[var(--color-warning)]"
        >
          <Layers className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          You&apos;re at your limit of {capacity.maxActiveClaims} active jobs — this
          one is still in the pool for whenever you have a free slot.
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
  onLoadAssets,
  deliverable,
}: {
  request: EditorRequestDto;
  now: Date;
  state: { busy?: boolean; error?: string; done?: boolean };
  onDeliver: (file: File, note: string | null) => void;
  onLoadAssets?: (id: string) => Promise<EditorAssetBundleDto | null>;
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

      {/* Both clocks, on a job the editor now owns. `ScheduledLine` is the
          creator's plan; `BindingDeadline` fires only when that plan is TIGHTER
          than the SLA badge above, which is the case the editor would otherwise
          have to work out from two timestamps. */}
      <ScheduledLine request={request} now={now} />
      <BindingDeadline request={request} now={now} />

      {/* ⚠️ THE CREATOR'S DIRECTIONS, ON THE ROW WHERE THE WORK HAPPENS.
          `EditRequest.notes` was already on the wire and already rendered on
          the POOL row — and then VANISHED the moment an editor claimed the job,
          which is precisely when they need it. A brief you can read while
          deciding and not while working is a decorative field. Unclamped here
          (the pool preview is clamped), above the downloads, so the screen
          reads: what they want → their material → your delivery. */}
      <CreatorBrief request={request} />

      {/* THE JOB IS TAKEN, SO THE MATERIAL IS AVAILABLE. This sits ABOVE the
          deliver form on purpose: you download the source, then you upload the
          cut, and the screen reads in that order. It appears ONLY on a claimed
          row — the pool row deliberately has no downloads, because the whole
          authorization rule is "when they take the job". */}
      <AssetDownloads request={request} onLoadAssets={onLoadAssets} />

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

/**
 * The creator's directions, in full, on a job this editor holds.
 *
 * Owner, 2026-08-08: *"also allow a place for notes/directions along with
 * material upload"*. `EditRequest.notes` already existed, was already selected
 * into `EditorRequestDto`, and was already rendered on the POOL row — the two
 * things missing were a way for a creator to WRITE it
 * (`ComposerAssetsStep`'s "Notes for the editor") and any sight of it AFTER the
 * claim. A field with no input and no read at the point of use is 0% of a
 * feature.
 *
 * `whitespace-pre-wrap` and no clamp: this is prose the creator wrote for this
 * editor, and truncating a brief is how an editor misses the one line that
 * mattered. It is rendered as TEXT — React escapes it, and nothing here parses
 * markup.
 */
function CreatorBrief({ request }: { request: EditorRequestDto }) {
  if (!request.notes) return null;
  return (
    <div
      data-testid="editor-creator-brief"
      className="surface-secondary flex flex-col gap-1 px-3 py-2"
    >
      <span className="font-mono text-micro uppercase text-themed-muted">
        What the creator asked for
      </span>
      <p className="whitespace-pre-wrap text-body-sm text-themed">
        {request.notes}
      </p>
    </div>
  );
}

/**
 * ═══ THE INGREDIENT DOWNLOADS ══════════════════════════════════════════════
 * Owner: *"on the editor side when they take the job they should be able to
 * download all the assets."*
 *
 * ── A LIST OF LINKS, NOT A ZIP ─────────────────────────────────────────────
 * "Download all" is one press that starts N transfers, not one archive. A
 * server-side zip would have to stream up to `MAX_INGREDIENT_TOTAL_BYTES` (1 GB
 * of video) through a serverless function with a fixed memory ceiling and a
 * wall-clock timeout, would add a dependency nothing else in this repo needs,
 * and fails ALL-OR-NOTHING — one unreadable object halfway through kills the
 * archive after the editor has already waited for it. Links degrade instead:
 * nine files stay downloadable when the tenth is missing. Argued in full in
 * lib/editor/asset-bundle.ts.
 *
 * ── WHY THE LINKS ARE FETCHED ON PRESS ─────────────────────────────────────
 * A presigned GET is a bearer token with a five-minute life. Minting them with
 * the queue would hand out live capabilities for jobs the editor never opened,
 * and they would have expired by the time they clicked. So: press, mint, use.
 * The expiry is SHOWN, because a link that silently stops working reads as a
 * broken product rather than as a security property.
 *
 * ── ONE BAD ASSET NEVER BREAKS THE REST ────────────────────────────────────
 * The server returns `url: null` for an object it could not sign rather than
 * failing the response, and this renders that row as unavailable next to nine
 * working buttons. `getPublicUrl()` throwing inside a `.map` is exactly how
 * this repo once 500'd an entire planner.
 */
function AssetDownloads({
  request,
  onLoadAssets,
}: {
  request: EditorRequestDto;
  onLoadAssets?: (id: string) => Promise<EditorAssetBundleDto | null>;
}) {
  const [bundle, setBundle] = useState<EditorAssetBundleDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!onLoadAssets) return;
    setBusy(true);
    setError(null);
    try {
      const next = await onLoadAssets(request.id);
      if (!next) {
        setError("Those files aren't available to you.");
        return;
      }
      setBundle(next);
    } catch {
      setError("Couldn't get the download links. Try again.");
    } finally {
      setBusy(false);
    }
  }, [onLoadAssets, request.id]);

  // The creator attached nothing — say so plainly rather than offering a
  // control that would return an empty list.
  if (request.assetCount === 0) {
    return (
      <p
        data-testid="editor-assets-none"
        className="font-mono text-micro uppercase text-themed-muted"
      >
        No material attached
      </p>
    );
  }

  const usable = (bundle?.assets ?? []).filter((a) => a.url);

  return (
    <div
      data-testid="editor-assets"
      className="flex flex-col gap-2 border border-[var(--hairline)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-micro uppercase text-themed-muted">
          The creator&apos;s material · {request.assetCount} file
          {request.assetCount === 1 ? "" : "s"}
        </span>
        {bundle === null && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="editor-assets-load"
            disabled={busy || !onLoadAssets}
            onClick={() => void load()}
          >
            {busy ? (
              <span className="inline-flex items-center gap-2">
                <RippleLoader
                  variant="inline"
                  hideLabel
                  color="current"
                  label="Preparing downloads"
                  size={14}
                />
                Preparing…
              </span>
            ) : (
              <span className="inline-flex items-center gap-2">
                <Download className="h-3.5 w-3.5" aria-hidden="true" /> Get files
              </span>
            )}
          </Button>
        )}
      </div>

      {bundle && (
        <>
          <ul className="flex flex-col gap-1.5">
            {bundle.assets.map((a) => (
              <li
                key={a.id}
                data-testid="editor-asset-row"
                className="flex flex-wrap items-center gap-2 text-body-sm"
              >
                <span className="font-mono text-micro uppercase text-themed-muted">
                  {a.kind}
                </span>
                <span className="min-w-0 flex-1 truncate text-themed">
                  {a.filename}
                </span>
                <span className="shrink-0 font-mono text-micro tabular-nums text-themed-muted">
                  {formatAssetBytes(a.sizeBytes)}
                </span>
                {a.url ? (
                  <a
                    href={a.url}
                    download={a.filename}
                    data-testid="editor-asset-download"
                    className="inline-flex shrink-0 items-center gap-1.5 font-medium text-[var(--color-primary)] hover:underline"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Download
                  </a>
                ) : (
                  <span
                    data-testid="editor-asset-unavailable"
                    className="shrink-0 text-themed-muted"
                  >
                    Unavailable
                  </span>
                )}
              </li>
            ))}
          </ul>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Stated, not hidden. A link that quietly stops working reads as a
                broken product; "they expire in 5 minutes, press again" reads as
                a deliberate protection. */}
            <span className="font-mono text-micro uppercase text-themed-muted">
              Links expire in {Math.max(1, Math.round(bundle.expiresInSeconds / 60))}{" "}
              min
            </span>
            {usable.length > 1 && (
              <a
                data-testid="editor-assets-download-all"
                href={usable[0]!.url!}
                download={usable[0]!.filename}
                onClick={() => {
                  // The FIRST file is the anchor's own navigation, so it
                  // downloads even with JS disabled; the rest are opened here.
                  // Deliberately not `window.open` for all of them — a popup
                  // blocker would silently eat every one.
                  for (const a of usable.slice(1)) {
                    const el = document.createElement("a");
                    el.href = a.url!;
                    el.download = a.filename;
                    el.rel = "noreferrer";
                    document.body.appendChild(el);
                    el.click();
                    el.remove();
                  }
                }}
                className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-primary)] hover:underline"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Download all {usable.length}
              </a>
            )}
          </div>
        </>
      )}

      {error && <RowError message={error} />}
    </div>
  );
}

/** Human byte size for the asset list. Mirrors lib/editor/ingredients.ts'
 *  `formatBytes`, which is not imported here because that module is the
 *  server-and-client RULES module and this is presentation. */
function formatAssetBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${Math.round((bytes / (1024 * 1024 * 1024)) * 10) / 10} GB`;
  }
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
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

/**
 * An absolute instant in the VIEWER's zone, with the zone named.
 *
 * `timeZoneName: "short"` is not decoration — without it, "Aug 9, 2:00 PM" is
 * only unambiguous to someone who already knows which zone rendered it, which
 * is exactly the wrong assumption for a marketplace whose editors and creators
 * are in different countries by design.
 */
function localInstant(d: Date): string {
  try {
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  } catch {
    // A runtime without full ICU still has to render something readable rather
    // than throw inside a list item.
    return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  }
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
