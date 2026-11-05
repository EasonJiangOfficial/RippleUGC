"use client";
import { TranslatedEditorNote } from "@/components/editor/TranslatedEditorNote";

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
 * or a 7px square dot plus a micro-caps Inter label. Deadlines are figures, so
 * they are tabular (Inter, never mono). Radius is 0 (`--radius`) throughout — the pills
 * are gone, and depth is the hairline, never a shadow.
 *
 * `LAPSE_META` used to pack four Tailwind classes into one `tone` string that
 * the row then re-parsed with `.split(" ")[0]` to recover a border colour.
 * That is now two named fields, so the row edge and the tag colour are
 * declared rather than reconstructed.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Film,
  FileVideo,
  Globe,
  Hourglass,
  Inbox,
  Layers,
  Play,
  RotateCcw,
  ShieldAlert,
  Undo2,
  Upload,
  UserX,
  X,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/shadcn/avatar";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { InlineVideoPlayer } from "@/components/inspiration/InlineVideoPlayer";
import { toPlayerPlatform } from "@/lib/planner/reference-video";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import {
  ViewsOverTimeChart,
  type ViewHistorySeriesInput,
} from "@/components/posts/ViewsOverTimeChart";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { safeJson } from "@/lib/safe-json";
import { useToast } from "@/lib/toast-context";
// The reason sets are a PURE leaf (no imports at all) so a client component can
// hold them. Never restate these options as JSX literals: the server validates
// against this exact list, and a hardcoded copy is a control that drifts more
// permissive than its gate.
import {
  EDITOR_ESCALATION_REASONS,
  EDITOR_RELEASE_REASONS,
  EDIT_REQUEST_ISSUE_NOTE_MAX,
  ISSUE_REASON_OTHER,
  RELEASE_REFUSAL,
  type IssueReasonOption,
} from "@/lib/editor/issue-reasons";
import {
  safeExternalHref,
} from "@/lib/planner/reference-video";
import {
  Countdown,
  formatDuration,
  urgencyOf,
  URGENCY_EDGE,
  type DeadlineUrgency,
} from "@/components/editor/JobCountdown";
// ⚠️ THE ONE SOURCE FOR WHAT A JOB'S STATE IS CALLED. Every chip on this
// surface prints `statusChipLabel()`; nothing here re-words a status. See that
// module's docblock for the contradiction that made it necessary.
import {
  editorRequestState,
  editorRequestStateMeta,
  statusChipLabel,
  type EditorStatusIcon,
} from "@/lib/editor/editor-request-state-meta";
import { cn } from "@/lib/utils";
import { editorPayCreditsLabel, editorPayCents } from "@/lib/editor/earnings";
import { formatCredits } from "@/lib/credits/cash-value";
// ⚠️ EVERY SENTENCE ON THIS SURFACE COMES OUT OF `lib/i18n/en/marketplace.ts`.
// The editor picks their language once (`EditorLocaleProvider`) and this file
// renders keys, never literals — a literal here is a string four locales
// silently cannot translate, which is exactly how half this page stayed in
// English after the owner switched it to Hindi.
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { translatorFor, type Translator } from "@/lib/i18n/catalogue";
import { DEFAULT_LOCALE } from "@/lib/i18n/locales";

/**
 * The English translator, used as the DEFAULT argument of the one pure helper
 * here that is called outside React (`readReference`, which the slide-out test
 * calls directly with a single argument). A component passes its own bound `t`.
 */
const EN_MARKETPLACE: Translator<"marketplace"> = translatorFor(
  DEFAULT_LOCALE,
  "marketplace",
);

export { urgencyOf, formatDuration };
export type { DeadlineUrgency };

/**
 * Tag: 1px current-colour border, 2px radius, transparent fill, Inter caps.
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
  "inline-flex max-w-full items-center gap-1.5 rounded-sm border border-current px-2 py-0.5 text-micro uppercase";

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
  /**
   * The creator's avatar. OPTIONAL here — exactly as `referenceVideoType` is,
   * and for its stated reason: nine harness fixtures and the board tests
   * construct these literals by hand, and a required field would break every
   * one of them for a decoration. Absent/null ⇒ the byline falls back to
   * initials, which is what `AvatarFallback` is for.
   */
  creatorImage?: string | null;
  brandId: string | null;
  /** Planner post link, present on current queue rows; absent on older cached rows. */
  scheduledPostId?: string | null;
  title: string | null;
  caption: string | null;
  notes: string | null;
  /**
   * ⚠️ A STORAGE/ROW ID. NEVER RENDER IT. It is the join key for the reference
   * preview below, and for `/api/thumbnail`. Owner, on seeing
   * `Reference: f06qrxz7qjahi990i9bp70ks` on a job card: the editor's whole
   * decision rests on SEEING the reference, and an opaque id is the one thing
   * on the card that carries no information at all. `readReference()` is the
   * only sanctioned consumer.
   */
  referenceVideoId: string;
  /**
   * `TREND_VIDEO` | `PUBLIC_CREATOR_VIDEO` | null. Already on the wire — the
   * route returns `getEditorRequestQueue`'s rows verbatim — and OPTIONAL here
   * only so an older cached payload (and the pre-existing harness fixtures)
   * still type-check. `null`/absent means the reference cannot be played
   * inline: there is no model to fetch insights or media from. See
   * `readReference`.
   */
  referenceVideoType?: string | null;
  /**
   * The `{title, thumbnailUrl, videoUrl, postUrl, platform}` snapshot the
   * creator's attach path persisted (`lib/planner/reference-video.ts`). `unknown`
   * because it is JSON on the wire and this component is the boundary that
   * validates it — see `readReference`, which mirrors `readReference` in
   * lib/editor/pool-queue.ts field for field.
   */
  referenceVideoSnapshot?: unknown;
  assetCount: number;
  videoCount?: number;
  /** Recorded at claim for this editor; null on open, forfeited or other rows. */
  recordedEditorPayCents?: number | null;
  deliveries?: Array<{ index: number; assetPath: string }>;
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
  /**
   * ═══ IS THIS A REMAKE, AND WHY? ════════════════════════════════════════
   * `GET /api/editor/requests` returns these on every row
   * (lib/editor/request-queue.ts). Without them a round-2 job is
   * indistinguishable from a fresh claim: same brief, fresh clock, no round
   * number, and no sight of the note that sent it back.
   *
   * OPTIONAL for the same reason `referenceVideoType` is — the harness
   * fixtures and board tests build these literals by hand, and an older
   * cached payload must still type-check. Absent/0 ⇒ a first delivery.
   */
  revisionCount?: number;
  latestRevisionNote?: string | null;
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
  /** Post IDs already occupying this editor's slot, supplied by the server. */
  activeScheduledPostIds?: string[];
}

/**
 * ═══ Q17 — "CAN THE EDITOR SEE HOW THE DELIVERED CUT DID?" ═════════════════
 * Owner, verbatim: *"for the posts delivered it should allow the editor to
 * click on it and see the performance if the post was posted."*
 *
 * THREE STATES, so the number's ABSENCE never reads as the editor's own
 * failure — never collapsed to "no data", never defaulted to a zero:
 *
 *   NO_POST     — never scheduled at all (or the planner row that once linked
 *                 it is gone). There is nothing to report on yet.
 *   NOT_POSTED  — a planner row exists, but the creator has not published it.
 *                 The edit is done; the number just isn't there yet.
 *   LIVE        — actually published. `series` is the EXACT shape
 *                 `ViewsOverTimeChart` already renders on the creator's own
 *                 post page and the brand's video page — reused here rather
 *                 than a second performance view.
 *
 * ⚠️ Money-free BY CONSTRUCTION, not by omission: no branch of this type has
 * anywhere to put a pay/earnings/credits field, so there is nothing to
 * accidentally leak and nothing to remember to strip.
 */
export type EditorRequestPerformanceDto =
  | { state: "NO_POST" }
  | { state: "NOT_POSTED" }
  | { state: "LIVE"; series: ViewHistorySeriesInput[] };

/** Progress + cancellation for one delivery upload. See `onDeliver`. */
export interface DeliverOptions {
  /** 0-100, real bytes transferred. Never a timed animation. */
  readonly onProgress?: (percent: number) => void;
  readonly signal?: AbortSignal;
  readonly priorPaths?: string[];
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
  /** Zero-based finished-video slot; null/absent for shared or legacy material. */
  outputIndex?: number | null;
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
  /**
   * The THREE-HOP delivery (presign → direct PUT → mark delivered) lives in
   * `EditorMarketplaceView`; this component only collects the file and the note.
   *
   * `options` is OPTIONAL and additive: `onProgress` receives real
   * bytes-transferred percentages from the PUT, and `signal` cancels it. A
   * caller that ignores both still works — which is what the visual harness and
   * several tests do.
   */
  onDeliver?: (
    id: string,
    files: Array<File | null>,
    note: string | null,
    options?: DeliverOptions,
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
 * ═══ THE STATUS CHIP — ONE COMPONENT, ONE SOURCE ═══════════════════════════
 * Owner, 2026-08-28: *"The component says 'delivered' while the slide out says
 * 'in progress'. Why do these contradict each other?"*
 *
 * They contradicted because this file answered the question three times: a
 * hand-written `Delivered ${date}` on the delivered card, a private
 * `LAPSE_META` table for the lapsed card, and — in the slide-out — no status
 * notion at all, only a deadline pill picked on `status === "AVAILABLE"`, which
 * handed every finished job the DELIVERY clock and its "no clock" label,
 * "In progress".
 *
 * All three are gone. `lib/editor/editor-request-state-meta.ts` names the
 * state; this renders it, in the spec's tag shape (§ Status: *"micro mono label
 * in the status color. Never a filled pill. Tag variant: 1px current-color
 * border, 2px radius, transparent fill."*). Q14's two timeout outcomes stay as
 * different from each other as they ever were — different label, tone, icon and
 * copy — they are simply declared once now instead of here.
 *
 * `data-status` carries the derived state so a test can assert the CAUSE
 * alongside the words, which is what `editor-lapse-badge`'s
 * `data-lapse-reason` did for the lapsed rows and still does.
 */
const STATUS_ICON: Record<EditorStatusIcon, typeof Clock> = {
  inbox: Inbox,
  clock: Clock,
  check: CheckCircle2,
  hourglass: Hourglass,
  userX: UserX,
  alert: AlertTriangle,
};

function StatusTag({
  request,
  testId = "editor-status-tag",
}: {
  request: EditorRequestDto;
  testId?: string;
}) {
  const meta = editorRequestStateMeta(request);
  const Icon = STATUS_ICON[meta.icon];
  return (
    <span
      data-testid={testId}
      data-status={editorRequestState(request)}
      data-lapse-reason={request.cancelReason ?? "UNKNOWN"}
      className={cn(TAG, "tabular-nums", meta.tone)}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{" "}
      {statusChipLabel(request)}
    </span>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE TWO CLOCKS — "how much time do I have to edit it?"
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ═══ WHICH DEADLINE ACTUALLY BINDS ═════════════════════════════════════════
 * Owner, 2026-08-08: *"it should tell them how much time they have to edit
 * it."* There are up to TWO answers and they can disagree, so this picks the
 * one that binds — the EARLIER — and names it.
 *
 *   SLA        `deliveryDeadlineAt` = claim time + EDIT_REQUEST_DELIVERY_WINDOW_MS
 *              (24h since 2026-08-15). Miss it and the Q14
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

/**
 * ═══ ONE STATE MACHINE, TWO SURFACES ═══════════════════════════════════════
 * Owner picked "que shows both of them": /editor/queue is now the single place
 * for work in flight, so the CLAIMED marketplace rows render there while the
 * pool stays on /editor/marketplace. Two surfaces, two queries, two row
 * components — but the same per-row busy/error/lost/capped bookkeeping and the
 * same slide-out.
 *
 * ⚠️ THIS HOOK IS THE SHARED PART, AND IT IS THE *ONLY* SHARED PART. The two
 * sections deliberately do NOT share a row renderer: an `EditTask` is delivered
 * by dropping a file in a Drive folder and cannot be refunded out from under
 * the editor; an `EditRequest` is delivered by presigned upload, costs the
 * creator 4 credits and CAN vanish on a Q14 deadline. The moment one component
 * renders both, those differences start leaking (see
 * app/editor/marketplace/page.tsx's docblock for the full argument).
 *
 * `onClaim`/`onDeliver` are each optional because the two consumers need
 * different halves: the pool board claims and never delivers, the queue's
 * marketplace section delivers and never claims.
 */
export function useJobBoard({
  onClaim,
  onDeliver,
  onRefresh,
}: {
  onClaim?: (id: string) => Promise<ActionResult>;
  onDeliver?: (
    id: string,
    files: Array<File | null>,
    note: string | null,
    options?: DeliverOptions,
  ) => Promise<ActionResult>;
  onRefresh?: () => void;
}) {
  const t = useEditorT("marketplace");
  /**
   * The open slide-out, held as an ID rather than as a row object so the panel
   * always renders the CURRENT payload: a claim or a delivery calls
   * `onRefresh`, the parent refetches, and the row this id resolves to moves
   * bucket (available → claimed → delivered) underneath the open panel. Holding
   * the object would pin the pre-claim copy on screen and offer a Claim button
   * for a job the editor already owns.
   */
  const [openJobId, setOpenJobId] = useState<string | null>(null);
  const [rowState, setRowState] = useState<
    Record<
      string,
      {
        busy?: boolean;
        error?: string;
        lost?: boolean;
        /**
         * The server's own sentence for WHY this row is gone, when it knows
         * something more specific than "someone got there first".
         *
         * ⛳ ADDED 2026-09-06 WITH THE SERVER SPLIT. `claimEditRequest` used to
         * answer every in-scope non-AVAILABLE row with ALREADY_CLAIMED, so this
         * board mapping EVERY 409 to `lost` was faithful to it. The server now
         * distinguishes WITHDRAWN / ALREADY_DELIVERED / ALREADY_YOURS, and a
         * board that kept rendering "someone got there first" for a job the
         * CREATOR withdrew would have moved the false statement one layer up
         * rather than fixing it.
         */
        lostMessage?: string;
        done?: boolean;
        capped?: boolean;
      }
    >
  >({});

  const setRow = useCallback(
    (
      id: string,
      patch: Partial<{
        busy: boolean;
        error: string;
        lost: boolean;
        lostMessage: string;
        done: boolean;
        capped: boolean;
      }>,
    ) => setRowState((s) => ({ ...s, [id]: { ...s[id], ...patch } })),
    [],
  );

  const claim = useCallback(
    async (id: string) => {
      if (!onClaim) return;
      setRow(id, {
        busy: true,
        error: undefined,
        lost: false,
        lostMessage: undefined,
        capped: false,
      });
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
          // Not a fault — the row is simply no longer claimable. Muted, and the
          // Accept control disables either way.
          //
          // ⛳ BUT SAY WHICH (2026-09-06). A 409 used to mean exactly one thing
          // (a lost race), so `t("claim.lost")` was true for all of them. The
          // server now separates WITHDRAWN, ALREADY_DELIVERED and ALREADY_YOURS
          // from a genuine lost race, and each carries its own sentence.
          // Rendering "someone got there first" over a job the CREATOR withdrew
          // would keep telling the editor about a colleague who does not exist.
          //
          // Falls back to `claim.lost` when the reason IS a lost race, or when
          // an older server sends no message — so nothing regresses if the two
          // deploy out of step.
          const specific =
            res.reason === "WITHDRAWN" ||
            res.reason === "ALREADY_DELIVERED" ||
            res.reason === "ALREADY_YOURS";
          setRow(id, {
            lost: true,
            lostMessage: specific ? (res.error ?? undefined) : undefined,
          });
        } else {
          setRow(id, { error: res.error ?? t("claim.failed") });
        }
      } finally {
        setRow(id, { busy: false });
      }
    },
    [onClaim, onRefresh, setRow, t],
  );

  const deliver = useCallback(
    async (
      id: string,
      files: Array<File | null>,
      note: string | null,
      options: DeliverOptions,
    ) => {
      if (!onDeliver) return;
      setRow(id, { busy: true, error: undefined });
      try {
        const res = await onDeliver(id, files, note, options);
        if (res.ok) {
          setRow(id, { done: true });
          onRefresh?.();
          return;
        }
        // The editor pressing X is not a failure and must not wear the failure
        // tone — same discipline as the 409 race above. The transport reports
        // it as a machine-readable reason rather than as prose, so this cannot
        // start depending on a message string.
        if (res.reason === "CANCELLED") return;
        setRow(id, { error: res.error ?? t("deliver.failed") });
      } finally {
        setRow(id, { busy: false });
      }
    },
    [onDeliver, onRefresh, setRow, t],
  );

  return { openJobId, setOpenJobId, rowState, claim, deliver };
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
  const t = useEditorT("marketplace");
  const clock = now ?? new Date();
  const { openJobId, setOpenJobId, rowState, claim, deliver } = useJobBoard({
    onClaim,
    onDeliver,
    onRefresh,
  });

  if (loading) {
    return (
      <div
        data-testid="editor-marketplace-loading"
        className="flex min-h-[40vh] items-center justify-center"
      >
        <RippleLoader variant="inline" hideLabel label={t("board.loading")} size={28} />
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
  const activeScheduledPostIds = new Set(queue?.activeScheduledPostIds ?? []);
  const samePostHasCapacity = (scheduledPostId: string | null | undefined) =>
    Boolean(scheduledPostId && activeScheduledPostIds.has(scheduledPostId)) &&
    capacity.activeClaims - 1 < capacity.maxActiveClaims;
  const claimed = queue?.claimed ?? [];
  const lapsed = queue?.lapsed ?? [];

  // Resolved fresh on every render, across the buckets a job can legitimately
  // move between while the panel is open. `undefined` ⇒ the row is gone (a lost
  // race drops it from the pool), and the panel simply does not render.
  //
  // ⚠️ `delivered` IS DELIBERATELY NOT IN THIS LOOKUP. Delivered rows no
  // longer render on THIS page at all — see the note where the section used
  // to live, just below — they render (and open their own slide-out) on
  // /editor/queue via `EditorDeliveredJobsPanel`.
  const openJob =
    openJobId === null
      ? null
      : ([...available, ...claimed].find((r) => r.id === openJobId) ?? null);

  return (
    <div
      data-testid="editor-marketplace"
      // ⚠️ NO `max-w-*` AND NO PADDING OF ITS OWN. Owner, 2026-08-27: *"I dont
      // like the emtpy space around around the right and left that arent
      // used"*. `AppShellFrame` already gives every page
      // `mx-auto max-w-[1600px] px-4 … 2xl:px-20`; this used to cap the queue
      // at 896px INSIDE that and double the gutter on top of it. A queue wants
      // the width.
      className="flex w-full flex-col gap-6"
    >
      <PageHeader
        title={t("board.title")}
        description={t("board.description")}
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
            title={t("board.openJobs.title")}
            count={available.length}
            emptyIcon={Inbox}
            // Same sentence as before, split across the display headline and
            // its shielded body plate — the surface changed, the words did not,
            // so the "an empty pool explains itself" test still reads it.
            emptyTitle={t("board.openJobs.emptyTitle")}
            emptyText={t("board.openJobs.emptyText")}
            emptyIsPoster
            twoUp
          >
            {available.map((r) => (
              <PoolRow
                key={r.id}
                request={r}
                now={clock}
                state={rowState[r.id] ?? {}}
                onClaim={() => claim(r.id)}
                onOpen={() => setOpenJobId(r.id)}
                // TWO independent conditions, and they are NOT the same thing:
                // `onClaim` is "this surface can claim at all" (the harness
                // renders without it), `atCapacity` is "you personally may not
                // right now". Collapsing them would lose the reason.
                claimable={Boolean(onClaim)}
                atCapacity={capacity.atCapacity && !samePostHasCapacity(r.scheduledPostId)}
                capacity={capacity}
              />
            ))}
          </Section>

          {/* ⚠️ "YOUR ACTIVE JOBS" IS NOT RENDERED HERE ANY MORE. Owner, after
              seeing this page report a different active-job count from /editor/queue
              reported "MY ACTIVE EDITS (0)": *"que shows both of them"*. The
              editor's work in flight — assigned Drive edits AND claimed
              marketplace jobs — now lives in one place, /editor/queue, in two
              clearly separated sections. See `EditorClaimedJobsPanel`.

              This page is the POOL: what you can take. The capacity strip stays
              because it is a constraint on CLAIMING, which is what happens
              here — it is the reason a Claim button is disabled, not a summary
              of work done elsewhere. */}
          {/* ⚠️ "DELIVERED BY YOU" IS NOT RENDERED HERE EITHER, as of the same
              ruling extended to its logical end. Owner: *"this should be in
              que if it isnt and also remove it from marketplace"*. Delivered
              work is the MOST finished thing there is — the marketplace is
              the open pool, what you could still take, and a delivered row is
              the opposite of that. It renders on /editor/queue instead, as
              its own terminal, collapsed-by-default section AFTER the two
              live ones — see `EditorDeliveredJobsPanel`, below. */}

          {lapsed.length > 0 && (
            <Section
              testId="editor-marketplace-lapsed"
              title={t("board.lapsed.title")}
              count={lapsed.length}
              emptyIcon={Clock}
              emptyText=""
              subtitle={t("board.lapsed.subtitle")}
            >
              {lapsed.map((r) => (
                <LapsedRow key={r.id} request={r} />
              ))}
            </Section>
          )}
        </>
      )}

      {/* ONE slide-out for the whole board, not one per row: it is a portal to
          document.body either way, and mounting a `VideoDetailBody` per card
          would start an insights fetch and a media probe for every job in the
          pool. */}
      {openJob && (
        <EditorJobSlideout
          request={openJob}
          now={clock}
          state={rowState[openJob.id] ?? {}}
          capacity={
            samePostHasCapacity(openJob.scheduledPostId)
              ? { ...capacity, atCapacity: false }
              : capacity
          }
          onClose={() => setOpenJobId(null)}
          onClaim={() => claim(openJob.id)}
          onDeliver={(files, note, options) =>
            deliver(openJob.id, files, note, options)
          }
          onLoadAssets={onLoadAssets}
          claimable={Boolean(onClaim)}
          deliverable={Boolean(onDeliver)}
        />
      )}
    </div>
  );
}

/**
 * ═══ THE MARKETPLACE HALF OF /editor/queue ═════════════════════════════════
 * Owner: *"que shows both of them"*. This renders the editor's CLAIMED
 * `EditRequest` rows — plus the job slide-out and the whole delivery flow — as
 * ONE SECTION of the queue page, beside (never mixed into) the assigned
 * `EditTask` pool.
 *
 * ⚠️ TWO SECTIONS, TWO QUERIES, TWO ROW COMPONENTS — and no shared row
 * renderer. That separation is the entire reason this was safe to do:
 *
 *   ASSIGNED (`EditTask`)     delivered by dropping a file in the creator's
 *                             Drive READY folder. Money-free. CANNOT be taken
 *                             back from the editor on a timer.
 *   MARKETPLACE (`EditRequest`) delivered by presigned upload, here. The
 *                             creator paid 4 credits, and a Q14 delivery
 *                             timeout CAN cancel it out from under the editor
 *                             and refund them.
 *
 * That asymmetry is made visible rather than smoothed over: only these rows
 * carry `Countdown`, because only these rows have a clock that can take the
 * work away. A cosmetic countdown on an assigned row, added to make the two
 * sections look symmetrical, would be a lie about what happens at zero.
 *
 * ⚠️ IT OWNS NO TRANSPORT. `useEditorRequests` (EditorMarketplaceView.tsx)
 * supplies both this and the pool board from ONE fetch of
 * `/api/editor/requests`, which is what stops this section's row count and the
 * marketplace's capacity strip drifting apart — the exact mismatch the owner
 * reported.
 */
export function EditorClaimedJobsPanel({
  rows,
  capacity,
  loading = false,
  loadError = null,
  onDeliver,
  onLoadAssets,
  onRefresh,
  now,
}: {
  rows: EditorRequestDto[];
  /** The SERVER's count. Shown here so this page and the marketplace's strip
   *  quote the same numerator, from the same payload. */
  capacity?: EditorCapacityDto;
  loading?: boolean;
  loadError?: string | null;
  onDeliver?: EditorMarketplaceBoardProps["onDeliver"];
  onLoadAssets?: (id: string) => Promise<EditorAssetBundleDto | null>;
  onRefresh?: () => void;
  now?: Date;
}) {
  const t = useEditorT("marketplace");
  const clock = now ?? new Date();
  const { openJobId, setOpenJobId, rowState, deliver } = useJobBoard({
    onDeliver,
    onRefresh,
  });
  const openJob = openJobId === null
    ? null
    : (rows.find((r) => r.id === openJobId) ?? null);
  /**
   * The open hand-back / flag dialog, held as `{id, mode}` for the SAME reason
   * `openJobId` is an id: the row is refetched under the dialog. `mode` lives
   * up here (not inside the dialog) because a release that comes back
   * `ALREADY_PAID_OUT` switches the open dialog to escalate — the editor has
   * already been paid out for that job, so it cannot go back to the pool and
   * flagging it is the only move left.
   */
  const [issue, setIssue] = useState<{ id: string; mode: IssueMode } | null>(null);
  const issueJob = issue === null
    ? null
    : (rows.find((r) => r.id === issue.id) ?? null);

  return (
    <section data-testid="editor-queue-marketplace" className="flex flex-col gap-3">
      {/* ⚠️ THE BLURB IS GONE, THE FACTS ARE NOT. Owner, 2026-08-27: *"this is
          way too wordy no one is going to read this, make the ui better"*.
          Four sentences of onboarding sat above a single card on a page an
          editor opens every day. Deleted: "Jobs you claimed from the editing
          marketplace" (the heading says it) and "you deliver these by
          uploading the finished cut here" (the Deliver control says it). Kept,
          because it changes what an editor does: missing the deadline returns
          the job and refunds the creator. Kept because it is a number, not a
          sentence: the capacity count, now a chip on the heading row. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-heading-3 text-themed">
          {t("claimed.heading")}{" "}
          <span className="tabular-nums">({rows.length})</span>
        </h2>
        {capacity && (
          <span
            data-testid="editor-queue-marketplace-capacity"
            data-active-claims={capacity.activeClaims}
            data-max-active-claims={capacity.maxActiveClaims}
            className="text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums text-themed-muted"
          >
            {t("capacity.count", {
              active: capacity.activeClaims,
              max: capacity.maxActiveClaims,
            })}
          </span>
        )}
        <p className="w-full text-body-sm text-themed-muted">
          {t("claimed.deadlineNote")}
        </p>
      </div>

      {loadError && (
        <div
          data-testid="editor-queue-marketplace-error"
          className="flex items-start gap-2 border border-[var(--color-danger)] px-4 py-3 text-body-sm text-[var(--color-danger)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{loadError}</span>
        </div>
      )}

      {loading ? (
        <div
          data-testid="editor-queue-marketplace-loading"
          className="surface-card flex items-center justify-center p-8"
        >
          <RippleLoader
            variant="inline"
            hideLabel
            label={t("claimed.loading")}
            size={24}
          />
        </div>
      ) : rows.length === 0 ? (
        // ⚠️ ITS OWN EMPTY STATE. "No assigned work" and "no claimed
        // marketplace jobs" are DIFFERENT facts, and a single page-level empty
        // message would hide which half is empty — an editor with four Drive
        // edits and no marketplace jobs must not be told they have no work.
        <div
          data-testid="editor-queue-marketplace-empty"
          className="surface-card flex items-center gap-3 p-5 text-body-sm text-themed-muted"
        >
          <FileVideo className="h-5 w-5 shrink-0" aria-hidden="true" />
          {t("claimed.empty")}{" "}
          <Link
            href="/editor/marketplace"
            className="font-medium text-[var(--color-primary)] hover:underline"
          >
            {t("claimed.emptyLink")}
          </Link>
        </div>
      ) : (
        // Two-across from `xl`, for the same reason the open pool is (see
        // `Section`'s `twoUp`): on one column a wide viewport puts ~700px of
        // nothing between the text and the Deliver button — the exact dead
        // space the owner reported, just wider now that the board no longer
        // caps itself at 896px.
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {rows.map((r) => (
            <ClaimedRow
              key={r.id}
              request={r}
              now={clock}
              state={rowState[r.id] ?? {}}
              onOpen={() => setOpenJobId(r.id)}
              onRelease={() => setIssue({ id: r.id, mode: "release" })}
            />
          ))}
        </div>
      )}

      {issueJob && issue && (
        <EditorIssueDialog
          // Keyed on the mode so switching release → escalate remounts with an
          // empty reason instead of carrying a release code into an escalation.
          key={`${issueJob.id}:${issue.mode}`}
          request={issueJob}
          mode={issue.mode}
          onModeChange={(mode) => setIssue({ id: issueJob.id, mode })}
          onClose={() => setIssue(null)}
          onDone={() => {
            setIssue(null);
            onRefresh?.();
          }}
        />
      )}

      {openJob && (
        <EditorJobSlideout
          request={openJob}
          now={clock}
          state={rowState[openJob.id] ?? {}}
          // No claiming happens on this page — these rows are already yours —
          // so a full/empty capacity here would change nothing. The fallback is
          // still the CLOSED one, on the same fail-closed reasoning as the
          // board's.
          capacity={
            capacity ?? {
              activeClaims: DEFAULT_MAX_ACTIVE_CLAIMS,
              maxActiveClaims: DEFAULT_MAX_ACTIVE_CLAIMS,
              atCapacity: true,
            }
          }
          onClose={() => setOpenJobId(null)}
          onClaim={() => {}}
          onDeliver={(files, note, options) =>
            deliver(openJob.id, files, note, options)
          }
          onLoadAssets={onLoadAssets}
          claimable={false}
          deliverable={Boolean(onDeliver)}
        />
      )}
    </section>
  );
}

/**
 * ═══ HANDING A JOB BACK, AND FLAGGING ONE — ONE DIALOG, TWO MODES ══════════
 *
 * Two actions, one component, because they differ only in the endpoint, the
 * reason set and the copy. The shape is identical: pick a bounded reason, add
 * an optional sentence, confirm.
 *
 *   release   POST /api/editor/requests/{id}/release   — the job goes back to
 *             the pool and a slot frees up.
 *   escalate  POST /api/editor/requests/{id}/escalate  — NOTHING changes about
 *             the job; it raises an alert for the owner to arbitrate.
 *
 * ⚠️ THE CONFIRM BUTTON MIRRORS THE SERVER VALIDATOR
 * (`validateIssueReason`, required: true): a code is mandatory on both paths,
 * and `OTHER` makes the note mandatory too. Letting the server be the only
 * check would mean the editor writes their explanation, presses the button and
 * is told no — the note they typed is exactly what we were asking for.
 *
 * ⚠️ IT TOASTS, and the rest of this file's actions do not. The inline
 * `RowError` banner suits an action whose result you are already staring at
 * (the upload progress bar is right there). A hand-back CLOSES the thing you
 * were looking at and changes a count on the other side of the page, so the
 * confirmation has to survive that — asked for by name by the owner. The
 * existing banner paths are left exactly as they are.
 */
type IssueMode = "release" | "escalate";

type MarketplaceKey = Parameters<Translator<"marketplace">>[0];

/**
 * ⚠️ KEYS, NOT SENTENCES. This table is module-level, so it cannot hold a `t`
 * — and a literal here would be a string no locale can reach. It names the
 * catalogue entry; the dialog resolves it against the reader's language.
 */
interface IssueModeCopy {
  readonly titleKey: MarketplaceKey;
  readonly ledeKey: MarketplaceKey;
  readonly confirmKey: MarketplaceKey;
  readonly options: readonly IssueReasonOption[];
  readonly path: string;
  readonly failureKey: MarketplaceKey;
}

const EDITOR_FORFEIT_PAY = editorPayCreditsLabel();
/**
 * ⚠️ THE MONEY IS FORMATTED HERE, ONCE, AND TRAVELS OPAQUE. It reaches the
 * catalogue as the whole `{pay}` token, symbol and all — a currency symbol does
 * not sit on the same side of the figure in every language, so it is never
 * assembled out of a symbol plus a number inside a translated sentence.
 */
const EDITOR_FORFEIT_PAY_LABEL = `$${EDITOR_FORFEIT_PAY}`;

const ISSUE_MODE_COPY: Record<IssueMode, IssueModeCopy> = {
  release: {
    titleKey: "issue.release.title",
    ledeKey: "issue.release.lede",
    confirmKey: "issue.release.confirm",
    options: EDITOR_RELEASE_REASONS,
    path: "release",
    failureKey: "issue.release.failure",
  },
  escalate: {
    titleKey: "issue.escalate.title",
    ledeKey: "issue.escalate.lede",
    confirmKey: "issue.escalate.confirm",
    options: EDITOR_ESCALATION_REASONS,
    path: "escalate",
    failureKey: "issue.escalate.failure",
  },
};

interface IssueResponse {
  ok?: boolean;
  error?: string;
  reason?: string;
  activeClaims?: number;
  maxActiveClaims?: number;
}

function EditorIssueDialog({
  request,
  mode,
  onModeChange,
  onClose,
  onDone,
}: {
  request: EditorRequestDto;
  mode: IssueMode;
  onModeChange: (mode: IssueMode) => void;
  onClose: () => void;
  /** Succeeded: close AND refetch the board, same as the deliver flow. */
  onDone: () => void;
}) {
  const t = useEditorT("marketplace");
  const toast = useToast();
  const copy = ISSUE_MODE_COPY[mode];
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const noteRequired = code === ISSUE_REASON_OTHER;
  const valid =
    code !== "" &&
    note.length <= EDIT_REQUEST_ISSUE_NOTE_MAX &&
    (!noteRequired || note.trim() !== "");

  async function submit() {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/editor/requests/${request.id}/${copy.path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reasonCode: code,
          reasonNote: note.trim() || undefined,
        }),
      });
      const body = await safeJson<IssueResponse>(res);
      if (!res.ok || !body?.ok) {
        toast.error(body?.error ?? t(copy.failureKey));
        // ALREADY_PAID_OUT (409) is not a retryable failure: the money for this
        // job has physically left, so it can never return to the pool. The only
        // useful next move is to flag it, so the dialog stays open and becomes
        // that.
        //
        // ⚠️ COMPARED AGAINST THE SERVER'S OWN CONSTANT, NOT A LITERAL. This
        // line read `"ALREADY_EARNED"` for a whole release cycle after the
        // server renamed the code — a string nothing emitted, which disabled
        // the ONLY entry into escalate mode with no error anywhere. The import
        // is what makes the next rename a build failure instead of a dead
        // branch.
        if (mode === "release" && body?.reason === RELEASE_REFUSAL.ALREADY_PAID_OUT) {
          onModeChange("escalate");
        }
        return;
      }
      if (mode === "release") {
        // The SERVER's post-release count, never a locally decremented one.
        // ⚠️ TWO WHOLE SENTENCES, NOT ONE PLUS A FRAGMENT. The freed-slot
        // clause used to be concatenated onto the end of the toast, which is
        // unwritable in any language whose clause order differs from English.
        const withSlots =
          body.activeClaims != null && body.maxActiveClaims != null;
        toast.success(
          withSlots
            ? t("issue.release.toastWithSlots", {
                pay: EDITOR_FORFEIT_PAY_LABEL,
                active: body.activeClaims!,
                max: body.maxActiveClaims!,
              })
            : t("issue.release.toast", { pay: EDITOR_FORFEIT_PAY_LABEL }),
        );
      } else {
        toast.success(t("issue.escalate.toast"));
      }
      onDone();
    } catch {
      toast.error(t(copy.failureKey));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      isOpen
      // No half-closing mid-request — same rule as RemoveCreatorDialog.
      onClose={busy ? () => {} : onClose}
      title={t(copy.titleKey)}
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <p className="text-body-sm font-medium text-themed">
            {request.title ?? t("issue.untitled")}
          </p>
          <p className="text-body-sm leading-relaxed text-themed-muted">
            {t(copy.ledeKey, { pay: EDITOR_FORFEIT_PAY_LABEL })}
          </p>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
            {t("issue.why")}
          </legend>
          {copy.options.map((opt) => (
            <label
              key={opt.code}
              className={cn(
                "flex cursor-pointer items-start gap-2.5 border px-3 py-2 text-body-sm transition-colors",
                code === opt.code
                  ? "border-[var(--color-primary)] text-themed"
                  : "border-themed text-themed-muted hover:text-themed",
              )}
            >
              <input
                type="radio"
                name={`issue-reason-${request.id}`}
                value={opt.code}
                checked={code === opt.code}
                onChange={() => setCode(opt.code)}
                data-testid={`editor-release-reason-${opt.code}`}
                // ⚠️ `color-scheme` IS LOAD-BEARING, NOT DECORATION. A native
                // radio is painted by the UA, and with no declared scheme the
                // browser paints the LIGHT control on our dark surface — every
                // UNCHECKED radio renders as a solid white dot, which reads as
                // "all six are selected". Caught on the dark 1440/390 captures.
                // The app toggles `.dark` on <html> (tailwind darkMode: "class"),
                // so the variant follows the real theme rather than
                // prefers-color-scheme.
                className="mt-0.5 shrink-0 accent-[var(--color-primary)] [color-scheme:light] dark:[color-scheme:dark]"
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </fieldset>

        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label
              htmlFor={`issue-note-${request.id}`}
              className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
            >
              {noteRequired ? t("issue.note.required") : t("issue.note.optional")}
            </label>
            <span className="text-micro tabular-nums text-themed-muted">
              {note.length}/{EDIT_REQUEST_ISSUE_NOTE_MAX}
            </span>
          </div>
          <textarea
            id={`issue-note-${request.id}`}
            rows={3}
            value={note}
            maxLength={EDIT_REQUEST_ISSUE_NOTE_MAX}
            onChange={(e) => setNote(e.target.value)}
            data-testid="editor-release-note"
            className="glass-input w-full resize-none px-3 py-2 text-body-sm"
          />
        </div>

        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>
            {t("issue.cancel")}
          </Button>
          <Button
            variant={mode === "release" ? "danger" : "primary"}
            size="sm"
            onClick={() => void submit()}
            disabled={!valid}
            isLoading={busy}
            data-testid="editor-release-confirm"
          >
            {t(copy.confirmKey)}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * ═══ THE THIRD, TERMINAL SECTION OF /editor/queue ══════════════════════════
 * Owner, verbatim: *"this should be in que if it isnt and also remove it from
 * marketplace"* — screenshotting the "DELIVERED BY YOU (9)" section that used
 * to live on /editor/marketplace.
 *
 * Same reasoning as `EditorClaimedJobsPanel`'s move, one step further: the
 * marketplace is the OPEN POOL — work you could still take. A delivered row
 * is the single most finished thing there is, so "remove it from the pool
 * page" is not a style choice, it is the same rule already applied to
 * claimed jobs, extended to its logical end.
 *
 * ⚠️ A THIRD TOP-LEVEL SECTION, NOT A SUB-SECTION OF "Marketplace jobs" —
 * decided and stated, not left implicit. Delivered `EditRequest` rows ARE
 * marketplace-lane work, so folding them under that heading is defensible.
 * But "Marketplace jobs" is the list an editor reads to answer "what do I
 * still owe?", and a terminal, already-handed-back row mixed into that same
 * list is exactly how that question stops being answerable at a glance —
 * the owner's rule for keeping ASSIGNED and MARKETPLACE apart applies with
 * equal force to keeping live and terminal apart. So this is its own
 * `<section>`, placed AFTER both live sections, built on a native `<details>`
 * rather than a second state variable to wire up.
 *
 * ⚠️ OPEN BY DEFAULT since 2026-08-31 — it used to be `collapsed by default`,
 * on the reasoning that a working editor accumulates many of these. Owner,
 * 2026-08-31, overruling that: *"It should be expanded by default. It
 * shouldn't be collapsed"*. The `<details>` stays, so the editor can still
 * fold it away; only the default flipped. Pinned by
 * `components/editor/__tests__/editor-queue-delivered-section.component.test.tsx`.
 *
 * ⚠️ DOES NOT RENDER WHEN EMPTY. Unlike the two live sections above (which
 * explain an empty pool/queue so the page never reads as broken), a fresh
 * editor with nothing delivered yet needs no third empty card telling them
 * so — "nothing delivered" is not a fact worth a whole section for.
 *
 * Clicking a row opens the SAME `EditorJobSlideout` the live sections use —
 * Q17, owner: *"for the posts delivered it should allow the editor to click
 * on it and see the performance if the post was posted."* No claim/deliver
 * affordance is possible on a delivered row, so `onClaim`/`onDeliver` are
 * inert no-ops (the same pattern `EditorClaimedJobsPanel` already uses for
 * the claim side above), and only `onLoadPerformance` does anything.
 */
export function EditorDeliveredJobsPanel({
  rows,
  onLoadPerformance,
  onRefresh,
  now,
}: {
  rows: EditorRequestDto[];
  onLoadPerformance?: (
    id: string,
  ) => Promise<EditorRequestPerformanceDto | null>;
  onRefresh?: () => void;
  now?: Date;
}) {
  const t = useEditorT("marketplace");
  const clock = now ?? new Date();
  const { openJobId, setOpenJobId } = useJobBoard({ onRefresh });
  const openJob =
    openJobId === null ? null : (rows.find((r) => r.id === openJobId) ?? null);

  if (rows.length === 0) return null;

  return (
    <details open data-testid="editor-queue-delivered" className="flex flex-col gap-3">
      {/* ⚠️ NO `uppercase` HERE, unlike every other section heading in this
          file — `<summary>` is an interactive control (it toggles the
          `<details>`), and the design guard bans caps on a control regardless
          of size (`__tests__/design/typography-hierarchy.test.ts`, "never
          sets an interactive control in caps"; its own rule is to fix the
          code, never grow the allowlist). */}
      {/* ⚠️ `text-label` (12px), NOT `text-micro` (10px). Owner, 2026-08-31,
          on this exact heading: *"I'm not sure why delivered by you is so
          small... I feel like nothing is this small anywhere"*. 10px was the
          smallest type on any editor page, and it sat under a `text-body-sm`
          (15px) lede — the sibling section headings on /editor/jobs are
          `font-mono text-label uppercase text-themed-muted`, so this now
          matches them at the same SIZE and differs only in case, which is the
          one difference the caps rule above forces. Do not shrink it back. */}
      {/* ⚠️ ONE KEY, NOT `EDITOR_REQUEST_STATE_META.DELIVERED.label` PLUS THE
          WORD "by you". The heading used to be assembled from the state table
          so it could never be headed one word while the cards under it wore
          another — but a two-fragment heading is unwritable in a language whose
          word order differs, and that table is English-only. The whole heading
          is now one catalogue sentence, and the guard against the two drifting
          apart moves to the copy review rather than to string concatenation. */}
      <summary className="cursor-pointer text-heading-3 text-themed">
        {t("delivered.heading")}{" "}
        <span className="tabular-nums">({rows.length})</span>
      </summary>
      <p className="max-w-2xl text-body-sm text-themed-muted">
        {t("delivered.lede")}
      </p>
      <div className="flex flex-col gap-3">
        {rows.map((r) => (
          <DeliveredRow key={r.id} request={r} onOpen={() => setOpenJobId(r.id)} />
        ))}
      </div>

      {openJob && (
        <EditorJobSlideout
          request={openJob}
          now={clock}
          state={{}}
          // No claiming happens from a delivered row's slide-out either — the
          // same fail-closed fallback the claimed panel uses above, for the
          // same reason (nothing here reads it, but it must never lie open).
          capacity={{
            activeClaims: DEFAULT_MAX_ACTIVE_CLAIMS,
            maxActiveClaims: DEFAULT_MAX_ACTIVE_CLAIMS,
            atCapacity: true,
          }}
          onClose={() => setOpenJobId(null)}
          onClaim={() => {}}
          onDeliver={() => {}}
          onLoadPerformance={onLoadPerformance}
          claimable={false}
          deliverable={false}
        />
      )}
    </details>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// SHELL PIECES
// ═══════════════════════════════════════════════════════════════════════════

function ScopeBadge({ scope }: { scope: EditorScopeDto }) {
  const t = useEditorT("marketplace");
  if (!scope.active) {
    return (
      <span data-testid="editor-scope-badge" className={cn(TAG, "text-themed-dim")}>
        <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" /> {t("scope.none")}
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
          <Globe className="h-3.5 w-3.5" aria-hidden="true" /> {t("scope.global")}
        </>
      ) : (
        <>
          <Layers className="h-3.5 w-3.5" aria-hidden="true" /> {t("scope.brand")}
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
  const t = useEditorT("marketplace");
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
        {t("capacity.count", { active: activeClaims, max: maxActiveClaims })}
      </span>
      <p className="min-w-0 text-body-sm text-themed-muted">
        {/* ⚠️ A `.one` / `.many` PAIR, CHOSEN HERE. There is no plural engine
            by design (see catalogue.ts), so the count picks the whole sentence
            rather than a fragment swapped inside one. */}
        {atCapacity
          ? t("capacity.atLimit", { max: maxActiveClaims })
          : t(
              remaining === 1
                ? "capacity.headroom.one"
                : "capacity.headroom.many",
              { remaining },
            )}
      </p>
    </div>
  );
}

function InactiveScopeCard() {
  const t = useEditorT("marketplace");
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
        <h2 className="text-heading-3">{t("scope.inactive.title")}</h2>
      </div>
      <p className="max-w-2xl text-body-sm text-themed-muted">
        {t("scope.inactive.body")}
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
  twoUp = false,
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
  /**
   * Lay the rows out two-across from `xl`.
   *
   * ⚠️ THIS IS HALF OF THE WIDTH FIX, NOT A DECORATION. Dropping the board's
   * own `max-w-4xl` gave the queue the full 1600px frame — and on a single
   * column that immediately re-created the defect the owner reported the FIRST
   * time ("a lot of dead horizontal space between the text block and the
   * button"), just wider: a 120px poster, a short title, and ~700px of nothing
   * before the Claim button. Two columns spend the width on MORE JOBS instead
   * of on more gap, which is also the answer to *"it'll just be a bigg que
   * stacked on top of eachother"*.
   *
   * Retrospective sections (lapsed) stay one column: they are context, and
   * two columns of history competes with the live pool above it.
   */
  twoUp?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section data-testid={testId} className="flex flex-col gap-3">
      <div>
        {/* `text-heading-3` (24px): the section that owns the page must not be
            the smallest type on it (owner, 2026-08-27, on the editor surface
            reading flat; again 2026-08-31 after 10px -> 12px was still too
            small). The lede below is 15px, so a 12px heading lost to its own
            body copy. Not mono, not uppercase — that treatment reads as a
            label rather than a heading. */}
        <h2 className="text-heading-3 text-themed">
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
      ) : twoUp ? (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{children}</div>
      ) : (
        children
      )}
    </section>
  );
}

/**
 * ═══ THE WHOLE CARD OPENS THE JOB ══════════════════════════════════════════
 * Owner: *"when I click on these cards in the marketplace it should open up the
 * slideout"*. The target is the card, not a thumbnail or a chevron.
 *
 * ⚠️ EVERY ACTION BUTTON INSIDE A CLICKABLE CARD MUST STOP PROPAGATION. Without
 * it, "Claim this job" both claims AND opens the panel — one press, two
 * outcomes, one of which the editor did not ask for.
 *
 * ⚠️ DELIBERATELY NOT `role="button"` + `tabIndex`. That would make the card a
 * tab stop that CONTAINS other tab stops, and announce a "button" whose own
 * content is three more buttons — worse for a keyboard or screen-reader user
 * than what is here now. The keyboard path is the explicit "Watch & read the
 * brief" control inside every card, which is a real `<button>` doing the same
 * thing; the card click is a pointer convenience layered on top of it, never
 * the only way in.
 */
function RowShell({
  children,
  className,
  testId,
  onClick,
}: {
  children: React.ReactNode;
  className?: string;
  testId?: string;
  onClick?: () => void;
}) {
  return (
    <div
      data-testid={testId}
      onClick={onClick}
      className={cn(
        // Owner, 2026-08-27: *"redo the desing of this card it looks
        // cramped"*. One step up on the padding, and the card's own children
        // step their gaps up with it.
        "surface-card flex flex-col gap-4 p-5 sm:p-6",
        // ── THE HOVER, COPIED FROM THE PLANNER ROW ──────────────────────────
        // Owner, 2026-08-27: *"when an editor hovers over the job card there
        // should be an effect just like if a creator hovered over a
        // plnanerrow"*.
        //
        // Lifted verbatim from `components/posts/PostPlannerTable.tsx:3313-3327`
        // (`data-testid="planner-row"`): `group` + `transition-colors` +
        // `hover:bg-[var(--surface-hover)]`. Same token, same transition, so
        // the two surfaces cannot drift into two different ideas of "hovered".
        //
        // ⚠️ NOT `duration-state` / `ease-state`. Those exist (globals.css:64)
        // but the planner row does NOT use them — it takes Tailwind's default
        // `transition-colors`. The instruction was to copy the planner row, and
        // copying it means copying its timing too.
        //
        // ⚠️ ONLY AN INTERACTIVE ROW LIGHTS UP, which is also the planner's own
        // rule: a card with no `onClick` opens nothing, and a hover affordance
        // on it promises a click that does nothing. `group` is bound to the
        // same condition so a non-interactive card cannot reveal
        // `group-hover:` children either.
        onClick && "group cursor-pointer transition-colors hover:bg-[var(--surface-hover)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Run a card action without also triggering the card's own open-the-job click. */
function stopAnd(run: () => void) {
  return (e: React.MouseEvent) => {
    e.stopPropagation();
    run();
  };
}

/**
 * ═══ THE ONE PRIMARY, THE ONE SECONDARY ════════════════════════════════════
 * Owner, twice, about both card states: *"there's not enough visual hierarchy
 * in these cards or emphasis on certain parts."* Everything on the card was
 * `text-body-sm` in one of two greys, so nothing was primary.
 *
 * `prominent` steps the job title up to `text-heading-3` on the two card states
 * the owner named. The retrospective rows (delivered / lapsed) keep the compact
 * heading: they are history, and giving an archived row the same weight as live
 * work is how the hierarchy gets spent twice on one screen.
 *
 * "no ingredients attached" is kept as an explicit, honest phrase rather than
 * being hidden — a card that silently omits it reads as "unknown".
 */
/** First letters of the creator's name, for the byline avatar's fallback.
 *  Same shape as the editor jobs list's copy — two components, one convention. */
function initialsOf(name: string | null): string {
  const base = (name ?? "").trim();
  if (!base) return "?";
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

function RequestHeading({
  request,
  prominent = false,
}: {
  request: EditorRequestDto;
  prominent?: boolean;
}) {
  const t = useEditorT("marketplace");
  return (
    <div className="min-w-0">
      <p
        data-testid="editor-request-title"
        className={cn(
          "truncate text-themed",
          prominent ? "text-heading-3" : "text-body-sm font-medium",
        )}
      >
        {request.title || request.caption || t("request.untitled")}
      </p>
      {/* A REAL BYLINE, not a grey line of text. Owner, 2026-08-27: *"it
          shoudnt say max creator it should have the creator name with their
          profile picture"*. "Max Creator" was never a placeholder — it is the
          creator's actual `User.name` — so the fix is the missing avatar, not
          the name. Same Avatar/AvatarFallback/initialsOf shape the editor's
          own jobs list already uses.

          "no ingredients attached" stays an explicit phrase: a card that
          silently omits it reads as "unknown". */}
      <div className="mt-1.5 flex min-w-0 items-start gap-2">
        <Avatar className="h-6 w-6 shrink-0">
          {request.creatorImage ? (
            <AvatarImage src={request.creatorImage} alt="" />
          ) : null}
          <AvatarFallback>{initialsOf(request.creatorName)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 text-body-sm text-themed-muted">
          <p className="truncate font-medium text-themed">
            {request.creatorName ?? t("request.anonymousCreator")}
          </p>
          <p className="flex flex-wrap gap-x-2 gap-y-0.5" data-testid="editor-output-pay-summary">
            <span>{request.assetCount > 0
            ? t(
                request.assetCount === 1
                  ? "request.ingredients.one"
                  : "request.ingredients.many",
                { count: request.assetCount },
              )
            : t("request.ingredients.none")}</span>
            <span>{t((request.videoCount ?? 1) === 1 ? "request.finishedVideos.one" : "request.finishedVideos.many", { count: request.videoCount ?? 1 })}</span>
            {request.status === "AVAILABLE" ? <span className="font-medium text-themed">{t("request.ripplePayEstimate", { amount: `$${formatCredits(editorPayCents() * (request.videoCount ?? 1))}` })}</span> : null}
            {request.mine && (request.status === "CLAIMED" || request.status === "DELIVERED") && request.recordedEditorPayCents != null ? <span className="font-medium text-themed">{t("request.payEarned", { amount: `$${formatCredits(request.recordedEditorPayCents)}` })}</span> : null}
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * ═══ THE CREATOR'S POST TIME, AS A CHIP ════════════════════════════════════
 * Owner, 2026-08-08: *"for jobs editors should be able to see when the creator
 * has it scheduled and it should tell them how much time they have to edit
 * it."* Owner, 2026-08-27: *"this is way too wordy no one is going to read
 * this, make the ui better"*.
 *
 * ⚠️ THIS USED TO BE TWO PARAGRAPHS AND IS NOW ONE CHIP. `ScheduledLine` said
 * "Creator had this scheduled for X; that time has passed, so the post is held
 * until the edit lands and the creator re-times it", and `BindingDeadline`
 * (now deleted) added "The creator's post time comes first: aim for that, not
 * the delivery deadline. Land it late and the post is held rather than
 * published late." Fifty words for one fact. Every FACT survives, in the
 * chip's suffix:
 *   passed   ⇒ "passed, held for your edit"  (HELD, never "expired" — the edit
 *              gates hold the post, so a late edit costs a reschedule, not the
 *              video, and an editor told "expired" abandons recoverable work)
 *   tighter  ⇒ "beat this, not the deadline" (the post time binds, not the SLA)
 *   ahead    ⇒ "in 8h"                       (the arithmetic, done for them)
 *
 * It sits BESIDE the delivery countdown and wears the same pill shape, because
 * both answer one question — when does this stop being useful — and a reader
 * comparing two clocks should not have to look in two places.
 *
 * ⚠️ RENDERED IN THE VIEWER'S OWN TIMEZONE, NOT THE CREATOR'S AND NOT UTC. The
 * payload is a UTC instant; `toLocaleString` with NO explicit `timeZone` uses
 * the reader's, which is the only zone an editor can act on without doing
 * arithmetic. The zone NAME is printed alongside it (`timeZoneName: "short"`)
 * so a screenshot, a shared inbox, or a colleague in another country cannot
 * silently misread a bare "2:00 PM". The EMAILS do the opposite (explicit UTC)
 * for the opposite reason: an email has no client-side `Intl` at read time.
 *
 * ⚠️ NO SCHEDULED TIME IS ITS OWN CHIP. `scheduledAt` is null for every request
 * raised from the old standalone board and for any whose planner row was
 * deleted — far more often than not — and rendering that as an absent or
 * defaulted clock would read as "unknown", which is a different and wrong
 * claim.
 */
/**
 * ⚠️ `min-h-7` + `flex-wrap`, NEVER the countdown's fixed `h-7`. This chip
 * carries a localised instant AND a suffix, and in a two-up card at 1440 that
 * is wider than the column. At a fixed height the text simply spilled out of
 * the pill and overlapped the row beneath it. `rounded-lg` rather than
 * `rounded-full` for the same reason: a two-line lozenge reads as a mistake.
 */
const POST_TIME_CHIP =
  "inline-flex min-h-7 max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg px-2.5 py-1 text-body-sm";

function ScheduledLine({
  request,
  now,
}: {
  request: EditorRequestDto;
  now: Date;
}) {
  const t = useEditorT("marketplace");
  const sched = request.scheduledAt ? new Date(request.scheduledAt) : null;
  const valid = sched && !Number.isNaN(sched.getTime()) ? sched : null;

  if (!valid) {
    return (
      <span
        data-testid="editor-scheduled-time"
        data-scheduled="none"
        className={cn(POST_TIME_CHIP, "bg-[var(--surface-secondary)] text-themed-muted")}
      >
        <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t("schedule.none")}
      </span>
    );
  }

  const untilPost = valid.getTime() - now.getTime();
  const past = untilPost <= 0;
  // Only when the creator's plan is TIGHTER than the SLA — the case an editor
  // would otherwise have to work out from two timestamps. Never on a passed
  // time: "beat this" is not advice anyone can act on about a moment gone by.
  const tighter = !past && deriveDeadlines(request, now).scheduleIsTighter;

  return (
    <span
      data-testid="editor-scheduled-time"
      data-scheduled="set"
      className={cn(
        POST_TIME_CHIP,
        past || tighter
          ? "bg-[color-mix(in_oklab,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
          : "bg-[var(--surface-secondary)] text-themed-muted",
      )}
    >
      <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {t("schedule.posts")}{" "}
      <span className="tabular-nums">{localInstant(valid)}</span>{" "}
      {/* The `{" "}` is NOT cosmetic — flex `gap` spaces the boxes but leaves
          `textContent` as "…PDTin 10h", which is what a screen reader says. */}
      {past ? (
        <span data-testid="editor-post-time-passed">{t("schedule.passed")}</span>
      ) : tighter ? (
        <span data-testid="editor-binding-deadline" data-binding="SCHEDULED">
          {t("schedule.beatThis")}
        </span>
      ) : (
        <span className="text-themed-dim">
          {t("schedule.in", { duration: formatDuration(untilPost) })}
        </span>
      )}
    </span>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE REFERENCE VIDEO — A THING YOU LOOK AT, NOT AN ID YOU READ
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * Owner, on the open-jobs list and then again on the active-jobs list:
 * *"there's not enough visual hierarchy ... the editor should be able to see
 * what the reference video looks like"* — and, one message later, *"and play
 * it"*.
 *
 * This board used to render `Reference: f06qrxz7qjahi990i9bp70ks` — a raw row
 * id, in a monospace font, to a human. It is the join key for a snapshot the
 * creator's attach path already persisted, so the title and the thumbnail were
 * on the wire the whole time and simply were not read.
 *
 * ⚠️ THE ID IS NEVER RENDERED, ON ANY BRANCH OF THIS FUNCTION — including the
 * degraded ones. `editor-marketplace-reference.component.test.tsx` scans the
 * board's entire rendered text for it.
 *
 * ═══ WHAT MAKES A REFERENCE PLAYABLE ═══════════════════════════════════════
 * `VideoDetailBody` (the ONE shared inspiration slide-out body — see its module
 * doc) needs a `source`, which is the backing Prisma model. An EditRequest's
 * `referenceVideoType` is `TREND_VIDEO | PUBLIC_CREATOR_VIDEO | null`, and the
 * first two are exactly two of the three `VideoInsightsSource` values. So:
 *
 *   type known  ⇒ playable. `InlineVideoPlayer` resolves and plays it on
 *                 RippleUGC (TikTok is mirrored to our own storage first —
 *                 never hot-linked, never a third-party iframe).
 *   type null   ⇒ NOT playable, and said so plainly. `lib/editor/
 *                 batch-edit-assign.ts` writes a bare URL into
 *                 `referenceVideoId` with `referenceVideoType: null` and no
 *                 snapshot at all; there is no model behind it to fetch media
 *                 or insights from. Those degrade to "open the original",
 *                 never to a dead player.
 *
 * YOUTUBE is a third, narrower degrade that is NOT handled here: the type is
 * known so the panel opens, but `InlineVideoPlayer` reports YouTube as
 * permanently unsupported (no playable-media path exists anywhere in this repo)
 * and renders its own "Open on YouTube" fallback. That is the same honest dead
 * end the creator side has, reached through the same component.
 *
 * ═══ NO SERVER-SIDE MEDIA RESOLUTION IS ADDED HERE ═════════════════════════
 * `thumbnailUrl` / `videoUrl` are strings the snapshot already carries; nothing
 * on this path calls `getPublicUrl`, so there is no throw for
 * `getPublicUrlSafe` to catch and no way for one bad reference to blank the
 * list. Playable media is resolved LATER and PER-VIDEO, by the play route the
 * inline player calls when the slide-out is open — one job at a time, never
 * across the list.
 */
export type EditorReferenceSource = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";

export interface EditorReferenceView {
  /** The backing model, or null when there is none to play. */
  readonly source: EditorReferenceSource | null;
  /** Human title. NEVER the id — falls back to a platform phrase. */
  readonly title: string;
  /** Poster for the tile and the player shell. */
  readonly posterUrl: string | null;
  /** Self-heal endpoint for a row whose stored thumbnail is missing/expired. */
  readonly healUrl: string | null;
  /** "Open the original" escape hatch, or null. Always http(s). */
  readonly externalHref: string | null;
  readonly platform: string | null;
  /** TRUE ⇒ `VideoDetailBody` can play it inline. */
  readonly playable: boolean;
}

function snapshotString(snapshot: unknown, key: string): string | null {
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const v = (snapshot as Record<string, unknown>)[key];
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

export function readReference(
  request: EditorRequestDto,
  // Defaulted so the one caller outside React (the slide-out test, which
  // asserts the honest English fallback) keeps its single-argument signature.
  t: Translator<"marketplace"> = EN_MARKETPLACE,
): EditorReferenceView {
  const snap = request.referenceVideoSnapshot;
  const source: EditorReferenceSource | null =
    request.referenceVideoType === "TREND_VIDEO" ||
    request.referenceVideoType === "PUBLIC_CREATOR_VIDEO"
      ? request.referenceVideoType
      : null;

  const platform = snapshotString(snap, "platform");
  const title =
    snapshotString(snap, "title") ??
    (platform
      ? t("reference.titleForPlatform", { platform })
      : t("reference.title"));

  // `selfHealingThumbUrl` needs a model to heal against. Without one, the
  // stored URL is all there is — PostThumbnail falls through to its placeholder
  // if it 404s rather than showing a broken image.
  const rawThumb = snapshotString(snap, "thumbnailUrl");
  const posterUrl = source
    ? selfHealingThumbUrl(request.referenceVideoId, source, rawThumb)
    : rawThumb;
  const healUrl = source
    ? `/api/thumbnail?id=${encodeURIComponent(request.referenceVideoId)}&type=${source}`
    : null;

  return {
    source,
    title,
    posterUrl,
    healUrl,
    externalHref: safeExternalHref(
      snapshotString(snap, "postUrl") ??
        snapshotString(snap, "videoUrl") ??
        // The bare-URL case (batch-edit-assign). Passed through the SAME
        // http(s) validator, so a `javascript:` value can never become an href.
        request.referenceVideoId,
    ),
    platform,
    playable: source !== null,
  };
}

/**
 * The card's reference tile: a 9:16 poster that IS the button that opens the
 * slide-out. The thumbnail is the primary information on the card — an editor
 * decides whether they want a job by looking at the video, so it is the first
 * thing in the reading order and the only image on the row.
 */
function JobThumb({
  reference,
  onOpen,
}: {
  reference: EditorReferenceView;
  onOpen: () => void;
}) {
  const t = useEditorT("marketplace");
  return (
    <button
      type="button"
      onClick={stopAnd(onOpen)}
      data-testid="editor-job-thumb"
      aria-label={t("reference.openAria", { title: reference.title })}
      // Owner, 2026-08-27: *"the card needs more pacing for the refernce
      // video"*. This docblock has always called the poster "the primary
      // information on the card" while rendering it at 56px — the smallest
      // thing on the row. 120px / 144px at 9:16 is 213px / 256px tall, which
      // is a poster you can actually judge a video from.
      className="group relative aspect-[9/16] w-[7.5rem] shrink-0 overflow-hidden border border-[var(--hairline)] bg-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)] sm:w-[9rem]"
    >
      <PostThumbnail
        src={reference.posterUrl}
        healUrl={reference.healUrl}
        alt=""
        imgClassName="h-full w-full object-cover"
        fallback={
          <span className="flex h-full w-full items-center justify-center text-white/40">
            <Film className="h-5 w-5" aria-hidden="true" />
          </span>
        }
      />
      {/* A play affordance, only where playing is actually possible.
          ⚠️ PERSISTENT, NOT HOVER-ONLY. Hover does not exist on touch, so the
          old `opacity-0 group-hover:opacity-100` scrim meant a phone editor
          was never told the poster plays. It brightens on hover/focus instead
          of appearing. */}
      {reference.playable && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/55 transition-colors duration-state ease-state group-hover:bg-black/80 group-focus-visible:bg-black/80">
            <Play className="h-4 w-4 fill-white text-white" aria-hidden="true" />
          </span>
        </span>
      )}
    </button>
  );
}

/**
 * The reference's NAME, next to its thumbnail — the line that used to print an
 * id. A button, not a link: it opens the in-app slide-out that plays the video,
 * which is the whole point of the owner's *"and play it"*.
 *
 * ⚠️ COLOURED WITH `--color-primary`, NOT `--accent`. `--accent` is a SURFACE
 * token, so `text-[var(--accent)]` paints link text in the hover-background
 * colour — near-invisible in BOTH themes. Caught in a visual capture once
 * already; do not "simplify" it back.
 */
function ReferenceLine({
  reference,
  onOpen,
}: {
  reference: EditorReferenceView;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={stopAnd(onOpen)}
      data-testid="editor-request-reference"
      data-reference-playable={reference.playable ? "true" : "false"}
      className="inline-flex max-w-full items-center gap-1.5 text-start text-body-sm font-medium text-[var(--color-primary)] hover:underline"
    >
      {reference.playable ? (
        <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span className="truncate">{reference.title}</span>
    </button>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE COUNTDOWN lives in components/editor/JobCountdown.tsx
// ═══════════════════════════════════════════════════════════════════════════
//
// `DeadlineUrgency`, `urgencyOf`, `URGENCY_EDGE`, `Countdown` and
// `formatDuration` moved out of this file on 2026-08-27 so the jobs QUEUE can
// group its rows by the same verdict that colours a card's rail. Re-exported
// here unchanged so existing importers (tests, the visual fixtures) do not
// move.

// ═══════════════════════════════════════════════════════════════════════════
// ROWS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ═══ THE CARD, REBUILT AROUND WHAT AN EDITOR ACTUALLY DECIDES WITH ═════════
 * Owner: *"there's not enough visual hierarchy"*, and there is *"a lot of dead
 * horizontal space between the text block and the button"*.
 *
 * The old card was a single column of same-weight lines with the Claim button
 * floated hard right, so a wide viewport put ~40% of the row's width between
 * the text and the only control. It now reads in three deliberate registers:
 *
 *   PRIMARY    the reference thumbnail + the job title. What is this job?
 *   SECONDARY  the creator, the ingredient count, the creator's plan.
 *   URGENT     the countdown — the one element allowed to shout, and the only
 *              thing that escalates (see `Countdown`).
 *
 * The dead space is gone because the row is now two columns, not one: a fixed
 * poster column and a fluid content column whose own last line carries the
 * controls. The button sits at the end of the content, not at the far edge of
 * the card.
 *
 * `PoolRow` and `ClaimedRow` are deliberately the SAME shape. The owner sent
 * the identical complaint about both lists ("*again* the editor should be able
 * to see what the reference video looks like"), so they are two states of one
 * card and share `JobThumb`, `RequestHeading`, `ReferenceLine` and `Countdown`.
 */
function PoolRow({
  request,
  now,
  state,
  onClaim,
  onOpen,
  claimable,
  atCapacity,
  capacity,
}: {
  request: EditorRequestDto;
  now: Date;
  state: {
    busy?: boolean;
    error?: string;
    lost?: boolean;
    lostMessage?: string;
    capped?: boolean;
  };
  onClaim: () => void;
  onOpen: () => void;
  claimable: boolean;
  /** THE SERVER's verdict, never a local tally. See `CapacityStrip`. */
  atCapacity: boolean;
  capacity: EditorCapacityDto;
}) {
  const t = useEditorT("marketplace");
  const remaining = msUntil(request.claimDeadlineAt, now);
  const reference = readReference(request, t);
  return (
    <RowShell
      testId="editor-pool-row"
      onClick={onOpen}
      className={URGENCY_EDGE[urgencyOf(remaining)]}
    >
      {/* THREE ROWS, NOT FIVE EQUAL SIBLINGS (owner, 2026-08-27: the card
          *"looks cramped"*):
            1  title + creator byline      PRIMARY, nothing else touches it
            2  reference · schedule · re-offered   SECONDARY, one wrap group
            3  countdown | ghost  primary  the decision row
          The countdown MOVED out of the title row into row 3: time-left is the
          fact that decides whether you press the button, so it belongs beside
          the button. It also stops competing with the title, and stops the
          390px wrap that forced `max-w-full` on the past-due sentences. */}
      <div className="flex gap-4 sm:gap-5">
        <JobThumb reference={reference} onOpen={onOpen} />

        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <RequestHeading request={request} prominent />

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <ReferenceLine reference={reference} onOpen={onOpen} />
            {request.reclaimCount > 0 && (
              <span
                data-testid="editor-reoffered-badge"
                className={cn(TAG, "text-[var(--color-danger)]")}
              >
                <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" />{" "}
                {t("pool.reoffered")}
              </span>
            )}
          </div>

          {/* The creator's brief, CLAMPED on a pool row: this is a preview to
              help an editor decide whether to take the job, and ten unclamped
              briefs would bury the ten Claim buttons. The FULL text is in the
              slide-out — see `CreatorBrief`. */}
          {/* `line-clamp-2`, not 3: this is a preview to help an editor decide
              whether to take the job, and the FULL text is one click away in
              the slide-out (`CreatorBrief`). */}
          {request.notes && (
            <p
              data-testid="editor-pool-notes"
              className="surface-secondary px-3 py-2 text-body-sm text-themed-muted"
            >
              <TranslatedEditorNote source={{ kind: "request", id: request.id, field: "original" }} original={request.notes} preview />
            </p>
          )}

          {/* The action row: the controls end the content column instead of
              floating to the card's right edge. */}
          <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-2">
            {/* THE CREATOR'S SCHEDULED TIME, ON AN UNCLAIMED JOB. The owner
                asked for it so an editor can judge BEFORE committing a slot —
                which matters more now that slots are capped at six. */}
            <div className="flex flex-wrap items-center gap-2">
              <Countdown
                testId="editor-claim-deadline"
                remainingMs={remaining}
                kind="claim"
              />
              <ScheduledLine request={request} now={now} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="editor-open-job"
              onClick={stopAnd(onOpen)}
            >
              <span className="inline-flex items-center gap-2">
                <Play className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                {t("job.openCta")}
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={stopAnd(onClaim)}
              // `atCapacity` joins the disabled set rather than replacing the
              // control, so the row still reads as claimable-later. The server
              // refuses it anyway (429) — this only stops the editor
              // discovering that by being told no.
              disabled={!claimable || atCapacity || state.busy || state.lost}
              data-testid="editor-claim-button"
              data-disabled-reason={
                atCapacity ? "AT_CAPACITY" : state.lost ? "LOST_RACE" : undefined
              }
              title={
                atCapacity
                  ? t("claim.atLimitTitle", { max: capacity.maxActiveClaims })
                  : undefined
              }
            >
              {state.busy ? (
                <span className="inline-flex items-center gap-2">
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    label={t("claim.busy")}
                    size={14}
                  />
                  {t("claim.busy")}
                </span>
              ) : (
                t("claim.cta")
              )}
            </Button>
            </div>
          </div>
        </div>
      </div>

      <ClaimOutcomes state={state} atCapacity={atCapacity} capacity={capacity} />
    </RowShell>
  );
}

/**
 * The three ways a claim ends, rendered identically wherever it was pressed.
 *
 * ⚠️ TWO of these are NORMAL OUTCOMES, and neither may wear the failure tone.
 * A 429 is the CAP ("not right now, and here is why"); a 409 is the RACE ("bad
 * luck, try the next row"). Rendering either in the red used for real failures
 * teaches editors the product is broken when it is working exactly as
 * specified — the race in particular will happen to every editor in a
 * first-to-claim pool.
 *
 * Extracted so the card and the slide-out cannot disagree about that: the
 * slide-out claims through the same `claim()` and reads the same `rowState`.
 */
function ClaimOutcomes({
  state,
  atCapacity,
  capacity,
}: {
  state: { error?: string; lost?: boolean; lostMessage?: string; capped?: boolean };
  atCapacity: boolean;
  capacity: EditorCapacityDto;
}) {
  const t = useEditorT("marketplace");
  return (
    <>
      {atCapacity && (
        <p
          data-testid="editor-claim-capped"
          className="inline-flex items-start gap-1.5 text-body-sm text-[var(--color-warning)]"
        >
          <Layers className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t("claim.holding", {
            active: capacity.activeClaims,
            max: capacity.maxActiveClaims,
          })}
        </p>
      )}

      {state.capped && (
        <p
          data-testid="editor-claim-refused-cap"
          className="inline-flex items-start gap-1.5 text-body-sm text-[var(--color-warning)]"
        >
          <Layers className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t("claim.refusedCap", { max: capacity.maxActiveClaims })}
        </p>
      )}

      {/* No longer claimable, rendered as a normal outcome — muted, not danger.
          `lostMessage` is the server's specific sentence (withdrawn / already
          delivered / already yours); absent, this is a genuine lost race. */}
      {state.lost && (
        <p
          data-testid="editor-claim-lost"
          className="inline-flex items-center gap-1.5 text-body-sm text-themed-muted"
        >
          <Inbox className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{" "}
          {state.lostMessage ?? t("claim.lost")}
        </p>
      )}
      {state.error && <RowError message={state.error} />}
    </>
  );
}

/**
 * The ACTIVE-job card. Same two-column shape as `PoolRow` by construction.
 *
 * ═══ THE DELIVER FLOW MOVED INTO THE SLIDE-OUT ═════════════════════════════
 * Owner's original ask was a slide-out with *"a place to upload the final
 * video"*, and the card's inline version was a bare native `<input type=file>`
 * ("Choose File | no file selected") with no drag-and-drop, no filename, no
 * size check and no progress.
 *
 * It is now ONE implementation, in the slide-out, where the reference video,
 * the brief, the creator's material and the upload sit together — which is the
 * order the work actually happens in. The card keeps a single "Deliver the cut"
 * button that opens it. Shipping the panel in both places would have meant two
 * upload affordances to keep in step; the whole reason the old one was wrong is
 * that nobody was keeping it in step with anything.
 */
function ClaimedRow({
  request,
  now,
  state,
  onOpen,
  onRelease,
}: {
  request: EditorRequestDto;
  now: Date;
  state: { busy?: boolean; error?: string; done?: boolean };
  onOpen: () => void;
  /** Open the hand-back dialog. Quiet by design — it must not rival Deliver. */
  onRelease: () => void;
}) {
  const t = useEditorT("marketplace");
  const remaining = useMemo(
    () => msUntil(request.deliveryDeadlineAt, now),
    [request.deliveryDeadlineAt, now],
  );
  const reference = readReference(request, t);

  return (
    <RowShell
      testId="editor-claimed-row"
      onClick={onOpen}
      className={URGENCY_EDGE[urgencyOf(remaining)]}
    >
      <div className="flex gap-4 sm:gap-5">
        <JobThumb reference={reference} onOpen={onOpen} />

        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <RequestHeading request={request} prominent />

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <ReferenceLine reference={reference} onOpen={onOpen} />
            {/* A REMAKE MUST BE VISIBLE FROM THE LIST. Without this a round-2
                job is indistinguishable from a fresh claim right here: same
                brief, fresh clock, no round number. The note itself is in the
                slide-out's brief block. */}
            {(request.revisionCount ?? 0) > 0 ? (
              <span
                data-testid="editor-claimed-round"
                className="rounded-control border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-2 py-0.5 text-micro font-semibold text-[var(--color-warning)]"
              >
                {t("brief.round", { count: (request.revisionCount ?? 0) + 1 })}
              </span>
            ) : null}
          </div>

          <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-2">
            {/* BOTH CLOCKS, SIDE BY SIDE, ONE PILL SHAPE EACH. The SLA is the
                loud one; the creator's post time is the quiet one next to it.
                They used to be a pill here and two paragraphs of prose further
                up the card — same two facts, read in two places. */}
            <div className="flex flex-wrap items-center gap-2">
              <Countdown
                testId="editor-delivery-deadline"
                remainingMs={remaining}
                kind="deliver"
              />
              <ScheduledLine request={request} now={now} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="editor-open-job"
              onClick={stopAnd(onOpen)}
            >
              <span className="inline-flex items-center gap-2">
                <Play className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                {t("job.openCta")}
              </span>
            </Button>
            {/* THE ONE QUIET EXIT. Ghost styling, plain text, no icon weight:
                delivering is the job, and this is what you do when you cannot.
                `stopAnd` keeps the click off the row, which would open the
                slide-out underneath.

                ⛔ "Flag request" WAS HERE AND IS GONE. Owner, 2026-08-27:
                *"remove the flag request ubutton I dont even know what that
                is"*. It was a ghost `Button` opening the SAME dialog as Hand
                back in `escalate` mode.

                Only the BUTTON was removed. `escalate` stays a live `IssueMode`,
                `EDITOR_ESCALATION_REASONS` stays, `POST
                /api/editor/requests/{id}/escalate` stays, and the admin triage
                surfaces (`EscalationInbox`, `AdminEditEscalationQueue`) keep
                reading that data. Deleting the backend is a separate decision
                the owner has not made — see this change's report for exactly
                what is now unreachable from the editor UI. */}
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="editor-release-open"
                onClick={stopAnd(onRelease)}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                  {t("claimed.handBack")}
                </span>
              </Button>
            </div>
            {state.done ? (
              <p
                data-testid="editor-deliver-done"
                className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-success)]"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />{" "}
                {t("deliver.done")}
              </p>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="editor-open-deliver"
                onClick={stopAnd(onOpen)}
              >
                <span className="inline-flex items-center gap-2">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                  {t("claimed.deliverCta")}
                </span>
              </Button>
            )}
            </div>
          </div>
        </div>
      </div>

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
  const t = useEditorT("marketplace");
  const note = request.latestRevisionNote ?? null;
  // `revisionCount` is 0 on a first delivery, so a returned cut is round 2.
  const round = (request.revisionCount ?? 0) + 1;
  // The brief block still renders when the creator wrote NO original notes but
  // did send the cut back — the note is then the only instruction there is.
  if (!request.notes && !note) return null;
  return (
    <div
      data-testid="editor-creator-brief"
      className="surface-secondary flex flex-col gap-1 px-3 py-2"
    >
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
        {t("brief.heading")}
        {round > 1 ? (
          <span data-testid="editor-brief-round" className="ms-2">
            {t("brief.round", { count: round })}
          </span>
        ) : null}
      </span>
      {request.notes ? (
        <p className="whitespace-pre-wrap text-body-sm text-themed">
          <TranslatedEditorNote source={{ kind: "request", id: request.id, field: "original" }} original={request.notes} />
        </p>
      ) : null}
      {/* Same warning tint the creator's own planner uses for this exact
          string (components/posts/PlannerViewerBoard.tsx
          `viewer-revision-note`) — this is the pool rail catching up. */}
      {note ? (
        <div
          data-testid="editor-revision-note"
          className="mt-1 rounded-control border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]"
        >
          <span className="font-semibold">{t("brief.revisionNote")}</span>{" "}
          <TranslatedEditorNote source={{ kind: "request", id: request.id, field: "revision" }} original={note} />
        </div>
      ) : null}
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
 * ── THE LIST IS THE DEFAULT STATE, NOT A REWARD FOR PRESSING ───────────────
 * Owner: *"it should allow me to see all the files"*, *"instead of just listing
 * 4 files"*, *"it reveals it after I hit download ... this should just be the
 * default state"*.
 *
 * This used to render `THE CREATOR'S MATERIAL · 4 FILES` and a `Get files`
 * button, and nothing else until it was pressed — the editor could not tell
 * what the four files WERE while deciding whether to take the job. The list was
 * already written; it was gated behind a click. The gate is gone.
 *
 * ── SO WHY IS THE ROW'S HREF OUR OWN ROUTE, NOT THE PRESIGNED URL? ─────────
 * Because listing on open and handing out 5-minute capabilities are not
 * compatible. `EDIT_REQUEST_ASSET_URL_TTL_SECONDS` is 300, and an editor is
 * SUPPOSED to sit here longer than that: reading the brief and watching the
 * reference video is the job. Auto-listing with the fetched URLs as the hrefs
 * would show four buttons that are already dead by the time they matter.
 *
 * So the href is `?download=<id>` on our own route, which re-signs per press.
 * The link in the DOM never expires; the capability it redirects to lives five
 * minutes and is spent immediately. That is why there is no longer a "links
 * expire in 5 min" line — expiry stopped being something the editor can
 * experience, so telling them about it would be noise about our plumbing.
 *
 * The mount fetch still signs (it is a local SigV4 HMAC over static env
 * credentials — no network, no bucket call), and that is what makes the
 * per-row UNAVAILABLE state honest: a row we could not sign says so instead of
 * rendering a button that 404s.
 *
 * ── THE LINKS ARE REAL DOWNLOADS ───────────────────────────────────────────
 * `<a download>` is IGNORED on a cross-origin href, and presigned S3 is always
 * cross-origin — so the attribute alone made these open in a tab, and made the
 * first file NAVIGATE THE PAGE AWAY, which cancelled the rest of "download
 * all" (owner: *"also the download all link doesnt work"*). The fix is the
 * `Content-Disposition` header, applied where the URL is signed
 * (`lib/editor/asset-bundle.ts` passes `attachmentFilename`); nothing here can
 * force a save on its own.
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
  const t = useEditorT("marketplace");
  const [bundle, setBundle] = useState<EditorAssetBundleDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasAssets = request.assetCount > 0;

  // Mounted only with the slideout (the board deliberately does NOT mount this
  // per card — see the `openJob` comment), so "on mount" is "when the editor
  // opens the job", which is exactly when they need to see what is in it.
  useEffect(() => {
    if (!onLoadAssets || !hasAssets) return;
    let cancelled = false;
    setBusy(true);
    setError(null);
    // `Promise.resolve(...)` rather than a bare `.then`: a caller that hands
    // back a non-promise (or throws synchronously) must degrade to this
    // section's own error state, never take the whole job panel down with it.
    // The brief, the reference video and the delivery control all live in the
    // same slideout and none of them depend on this fetch.
    Promise.resolve(onLoadAssets(request.id))
      .then((next) => {
        if (cancelled) return;
        if (!next) {
          setError(t("assets.forbidden"));
          return;
        }
        setBundle(next);
      })
      .catch(() => {
        if (!cancelled) setError(t("assets.loadFailed"));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onLoadAssets, request.id, hasAssets, t]);

  // The creator attached nothing — say so plainly rather than offering a
  // control that would return an empty list.
  if (request.assetCount === 0) {
    return (
      <p
        data-testid="editor-assets-none"
        className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
      >
        {t("assets.none")}
      </p>
    );
  }

  // A row is downloadable when the LISTING could sign it. The href it gets is
  // not that signature (see the module doc) — the listing's success is simply
  // the honest signal that the object is there and ours to serve.
  const usable = (bundle?.assets ?? []).filter((a) => !a.unavailableReason);
  const grouped = bundle?.assets.some((a) => a.outputIndex != null) ?? false;
  const assetSections = !bundle ? [] : grouped
    ? [
        ...Array.from({ length: request.videoCount ?? 1 }, (_, index) => ({
          label: t("assets.outputTitle", { count: index + 1 }),
          assets: bundle.assets.filter((asset) => asset.outputIndex === index),
        })),
        { label: t("assets.sharedMaterial"), assets: bundle.assets.filter((asset) => asset.outputIndex == null) },
      ].filter((section) => section.assets.length > 0)
    : [{ label: null, assets: bundle.assets }];
  const hrefFor = (assetId: string) =>
    `/api/editor/requests/${encodeURIComponent(request.id)}/assets?download=${encodeURIComponent(assetId)}`;

  return (
    <div
      data-testid="editor-assets"
      className="flex flex-col gap-2 border border-[var(--hairline)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          {t(
            request.assetCount === 1
              ? "assets.heading.one"
              : "assets.heading.many",
            { count: request.assetCount },
          )}
        </span>
        {busy && (
          <span
            data-testid="editor-assets-loading"
            className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
          >
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label={t("assets.loading")}
              size={14}
            />
            {t("assets.loading")}
          </span>
        )}
      </div>

      {bundle && (
        <>
          <ul className="flex flex-col gap-1.5">
            {assetSections.flatMap((section) => [
              ...(section.label ? [<li key={`heading-${section.label}`} className="pt-2 text-caption font-medium text-themed">{section.label}</li>] : []),
              ...section.assets.map((a) => (
              <li
                key={a.id}
                data-testid="editor-asset-row"
                className="flex flex-wrap items-center gap-2 text-body-sm"
              >
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                  {a.kind}
                </span>
                <span className="min-w-0 flex-1 truncate text-themed">
                  {a.filename}
                </span>
                <span className="shrink-0 text-micro tabular-nums text-themed-muted">
                  {formatAssetBytes(a.sizeBytes)}
                </span>
                {!a.unavailableReason ? (
                  <a
                    href={hrefFor(a.id)}
                    download={a.filename}
                    data-testid="editor-asset-download"
                    className="inline-flex shrink-0 items-center gap-1.5 font-medium text-[var(--color-primary)] hover:underline"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("assets.download")}
                  </a>
                ) : (
                  <span
                    data-testid="editor-asset-unavailable"
                    className="shrink-0 text-themed-muted"
                  >
                    {t("assets.unavailable")}
                  </span>
                )}
              </li>
              )),
            ])}
          </ul>

          {/* No "links expire in N min" line any more: the hrefs are our own
              route and do not expire, so that sentence would describe our
              plumbing rather than anything the editor can experience. */}
          {usable.length > 1 && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <a
                data-testid="editor-assets-download-all"
                href={hrefFor(usable[0]!.id)}
                download={usable[0]!.filename}
                onClick={() => {
                  // The FIRST file is the anchor's own navigation, so it still
                  // saves with JS disabled; the rest are started here.
                  // Deliberately not `window.open` — a popup blocker would eat
                  // every one silently.
                  //
                  // ⚠️ THIS ONLY WORKS BECAUSE THE RESPONSE IS AN ATTACHMENT.
                  // Previously every href was a cross-origin presigned S3 URL,
                  // where `download` is IGNORED: the anchor navigated the page
                  // away to file 1, which tore down the very handler still
                  // firing files 2..N, so "Download all" reliably produced one
                  // file at best. Signing with `attachmentFilename` makes the
                  // browser save instead of navigate, which is what keeps this
                  // handler alive to finish the loop.
                  for (const a of usable.slice(1)) {
                    const el = document.createElement("a");
                    el.href = hrefFor(a.id);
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
                {t("assets.downloadAll", { count: usable.length })}
              </a>
            </div>
          )}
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

// ═══════════════════════════════════════════════════════════════════════════
// THE JOB SLIDE-OUT — WATCH THE REFERENCE, READ THE BRIEF, HAND BACK THE CUT
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ═══ WHAT THE OWNER ASKED FOR ══════════════════════════════════════════════
 * *"there should be kinda like a slideout similar to what's on the creator side
 * that allows the editor to watch the reference video, and a place to upload
 * the final video"* — then, separately, *"and play it"*.
 *
 * ═══ IT IS THE CREATOR SIDE'S SLIDE-OUT, NOT A LOOKALIKE ═══════════════════
 * "Similar to what's on the creator side" is honoured by USING the creator
 * side's components, not by re-implementing their look:
 *
 *   `SlideoutPanel`    the same portal, backdrop, ref-counted body scroll-lock
 *                      and right-edge spring as `PlannerSlideout` and
 *                      `VideoPreviewSlideout`. Escape is wired here because
 *                      the panel deliberately does not listen for it itself —
 *                      the identical four-line effect `VideoPreviewSlideout`
 *                      and `ReferenceVideoViewer` each carry.
 * ═══ THE REFERENCE VIDEO IS NOT HERE ANY MORE ═════════════════════════════
 * Owner, verbatim: *"on the slideout move some of the stuff at the bottom to
 * the area that was cleared out, remove all refernce post videos, it doesnt
 * matter"*.
 *
 * This surface used to mount `VideoDetailBody` — the shared inspiration body —
 * at the top: the inline player, POST DETAILS (platform, handle, date), the
 * post's own caption and hashtags repeated, and an "Open the original" link.
 * An earlier pass had already turned the performance numbers off here, which
 * left that block's right column nearly empty; the owner then cut the rest.
 *
 * ⚠️ NOTHING THE EDITOR NEEDS WENT WITH IT. The caption is `request.caption`,
 * rendered in the CAPTION box below out of the JOB payload — not out of the
 * insights response. The creator's own files are `AssetDownloads`. So dropping
 * the body also drops both of its fetches (GET .../insights and the player's
 * media probe) from every job open, and with them the "Couldn't load video
 * details / Try again" surface that could only ever fail on a panel that no
 * longer shows video details.
 *
 * `VideoDetailBody` itself is untouched and every creator-side caller still
 * renders it in full — see the paired assertions in
 * `editor-marketplace-slideout.component.test.tsx`.
 *
 * ═══ WHAT FILLS THE SPACE ═════════════════════════════════════════════════
 * *"move some of the stuff at the bottom to the area that was cleared out"*.
 * The panel is `max-w-5xl` because it once held a portrait video beside a
 * column of details; with the video gone, one narrow stack down the middle of
 * it would be worse, not better. So the remaining halves sit SIDE BY SIDE at
 * `lg`: the brief (title, deadline, caption, ingredients, schedule) on the
 * left, and the editor's actual work — claim, or the creator's material plus
 * the delivery upload, or the delivered cut's performance — on the right,
 * where the insights column used to be. Below `lg` they stack, in the same
 * order they read today.
 *
 * ═══ WHO MAY SEE WHAT, AND WHY IT IS THE STATUS THAT DECIDES ═══════════════
 * Three affordances, three separate gates:
 *
 *   CLAIM     only on an `AVAILABLE` row. Disabled — with the reason stated,
 *             not merely greyed — when the server says the editor is at their
 *             six-job cap, so a control that would certainly 429 is never
 *             offered as live.
 *   MATERIAL  only on the editor's OWN claim. Presigned GETs are bearer tokens
 *             and the whole authorization rule is "when they take the job".
 *   DELIVER   only on the editor's own `CLAIMED` row (`mine && CLAIMED`).
 *             ⚠️ `mine` alone is NOT enough and neither is `CLAIMED` alone: a
 *             DELIVERED row is also `mine`, and a row claimed by someone else
 *             is also `CLAIMED`. Offering an upload on either is offering an
 *             action the server will refuse.
 */
function EditorJobSlideout({
  request,
  now,
  state,
  capacity,
  onClose,
  onClaim,
  onDeliver,
  onLoadAssets,
  onLoadPerformance,
  claimable,
  deliverable,
}: {
  request: EditorRequestDto;
  now: Date;
  state: {
    busy?: boolean;
    error?: string;
    lost?: boolean;
    lostMessage?: string;
    done?: boolean;
    capped?: boolean;
  };
  capacity: EditorCapacityDto;
  onClose: () => void;
  onClaim: () => void;
  onDeliver: (files: Array<File | null>, note: string | null, options: DeliverOptions) => void;
  onLoadAssets?: (id: string) => Promise<EditorAssetBundleDto | null>;
  /** Q17 — present only when opened from a DELIVERED row. See `DeliveredPerformance`. */
  onLoadPerformance?: (
    id: string,
  ) => Promise<EditorRequestPerformanceDto | null>;
  claimable: boolean;
  deliverable: boolean;
}) {
  const t = useEditorT("marketplace");
  const atCapacity = capacity.atCapacity;
  const isOpenJob = request.status === "AVAILABLE";
  // The state, from the one source. `live` decides whether a clock is drawn at
  // all — see the header block below for the defect that gate closes.
  const statusMeta = editorRequestStateMeta(request);
  const reference = readReference(request, t);
  // See the docblock: BOTH conditions, every time.
  const canDeliver = request.mine && request.status === "CLAIMED";
  // ⚠️ A SECOND COLUMN NEEDS SOMETHING WORTH PUTTING IN IT, not merely a
  // second thing. The three action blocks below are mutually exclusive
  // (AVAILABLE / CLAIMED / DELIVERED), and only two of them have any bulk: the
  // creator's material plus the delivery drop-zone, and the delivered cut's
  // chart. An AVAILABLE job's action is ONE BUTTON — split the panel for that
  // and you get a lone button stranded at the far right of a 5xl sheet with a
  // rule between it and the brief, which is worse than the hole this change
  // set out to close. So the claim stays in flow under the brief, and the
  // panel narrows to match.
  const twoUp =
    canDeliver || (request.status === "DELIVERED" && Boolean(onLoadPerformance));
  const claimRemaining = msUntil(request.claimDeadlineAt, now);
  const deliverRemaining = msUntil(request.deliveryDeadlineAt, now);

  // Escape — `SlideoutPanel` does not listen for it (see its docblock on why
  // `aria-modal` is deliberately absent).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  return (
    <SlideoutPanel
      open
      onClose={onClose}
      title={request.title || request.caption || t("slideout.untitled")}
      width={twoUp ? "max-w-5xl" : "max-w-2xl"}
    >
      <div
        data-testid="editor-job-slideout"
        className="flex flex-col gap-5 lg:flex-row lg:items-start"
      >
        {/* ── The brief ─────────────────────────────────────────────────── */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <RequestHeading request={request} prominent />
            {/* ═══ THE STATE, THEN THE CLOCK — AND THE CLOCK ONLY IF ONE RUNS ══
                Owner, 2026-08-28: *"The component says 'delivered' while the
                slide out says 'in progress'."*

                This slot used to hold ONLY a `Countdown`, chosen on a binary
                (`AVAILABLE ? claim : deliver`). That binary has no idea a job
                can be FINISHED, so a delivered row got the delivery clock, its
                deadline had already been cleared, and the countdown's honest
                label for a null clock — "In progress" — landed on a job the
                card two panels away correctly called Delivered.

                Now the state is named FIRST, from the same
                `statusChipLabel()` the card prints, and the countdown is gated
                on `meta.live` — a deadline is a claim that a clock still
                decides something, which is false the moment a job is delivered
                or lapsed. `EditingJobsList` had already reached this rule via
                `showJobProgress`; it lives in the shared meta now so a third
                surface cannot re-derive it a third way. */}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <StatusTag request={request} testId="editor-slideout-status" />
              {statusMeta.live && (
                <Countdown
                  testId={
                    isOpenJob
                      ? "editor-slideout-claim-deadline"
                      : "editor-slideout-delivery-deadline"
                  }
                  remainingMs={isOpenJob ? claimRemaining : deliverRemaining}
                  kind={statusMeta.clock ?? "deliver"}
                />
              )}
            </div>
          </div>

          {request.caption && (
            <div
              data-testid="editor-job-caption"
              className="surface-secondary flex flex-col gap-1 px-3 py-2"
            >
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                {t("slideout.caption")}
              </span>
              <p className="whitespace-pre-wrap text-body-sm text-themed">
                {request.caption}
              </p>
            </div>
          )}

          <CreatorBrief request={request} />
          <div>
            <ScheduledLine request={request} now={now} />
          </div>

          {/* ── The reference video: THE PLAYER, AND ONLY THE PLAYER ────────
              Owner, verbatim: *"it should still show the refernce video preview
              though just not the info"*.

              The previous pass removed the whole `VideoDetailBody` from this
              surface, which took the player out along with the text the owner
              was objecting to: POST DETAILS, the caption and hashtags repeated
              from the box above, "Open the original", and the performance
              numbers cut the round before. An editor still has to WATCH what
              they are cutting against. They do not have to read its stats.

              Mounted BARE rather than restoring `VideoDetailBody` behind flags.
              That shared body exists to bring the insights column and the script
              WITH it (commit d3f85bf2 unified four surfaces onto it), so every
              "turn this part off" flag is one six creator-side callers must keep
              passing correctly forever. This surface wants the player, so it
              takes the player.

              Keyed by the reference id: opening a DIFFERENT job while the panel
              is already open must reset the player's probe/retry state, which a
              stable element would not do.

              `playable` is false for YouTube and for any unknown platform. No
              link-out here on purpose — that escape hatch lived in the block the
              owner asked to remove. */}
          {reference.playable && reference.source && request.referenceVideoId && (
            <div className="aspect-[9/16] max-h-[60vh] w-full max-w-[280px] overflow-hidden rounded-xl bg-black">
              <InlineVideoPlayer
                key={request.referenceVideoId}
                id={request.referenceVideoId}
                source={reference.source}
                posterUrl={reference.posterUrl}
                platform={toPlayerPlatform(reference.platform)}
              />
            </div>
          )}

          {/* ── Claim ─────────────────────────────────────────────────────── */}
          {isOpenJob && (
            <div className="flex flex-col gap-2 border-t border-themed pt-5">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  onClick={onClaim}
                  disabled={!claimable || atCapacity || state.busy || state.lost}
                  data-testid="editor-slideout-claim-button"
                  data-disabled-reason={
                    atCapacity
                      ? "AT_CAPACITY"
                      : state.lost
                        ? "LOST_RACE"
                        : undefined
                  }
                  title={
                    atCapacity
                      ? t("claim.atLimitTitle", {
                          max: capacity.maxActiveClaims,
                        })
                      : undefined
                  }
                >
                  {state.busy ? (
                    <span className="inline-flex items-center gap-2">
                      <RippleLoader
                        variant="inline"
                        hideLabel
                        color="current"
                        label={t("claim.busy")}
                        size={14}
                      />
                      {t("claim.busy")}
                    </span>
                  ) : (
                    t("claim.cta")
                  )}
                </Button>
              </div>
              <ClaimOutcomes
                state={state}
                atCapacity={atCapacity}
                capacity={capacity}
              />
            </div>
          )}
        </div>

        {twoUp && (
          <div className="flex min-w-0 flex-1 flex-col gap-5 border-t border-themed pt-5 lg:border-s lg:border-themed lg:border-t-0 lg:ps-5 lg:pt-0">
          {/* ── Your material, then your delivery — in that order ──────────── */}
          {canDeliver && (
            <div className="flex flex-col gap-3">
              <AssetDownloads request={request} onLoadAssets={onLoadAssets} />
              {state.done ? (
                <p
                  data-testid="editor-deliver-done"
                  className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-success)]"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />{" "}
                  {t("deliver.done")}
                </p>
              ) : (
                (request.videoCount ?? 1) > 1 ? <MultiDeliverPanel
                  key={request.id}
                  videoCount={request.videoCount ?? 1}
                  priorPaths={request.deliveries?.map((delivery) => delivery.assetPath) ?? []}
                  busy={Boolean(state.busy)}
                  deliverable={deliverable}
                  onDeliver={onDeliver}
                /> : <DeliverPanel
                  busy={Boolean(state.busy)}
                  deliverable={deliverable}
                  failed={Boolean(state.error)}
                  onDeliver={onDeliver}
                />
              )}
              {state.error && <RowError message={state.error} />}
            </div>
          )}

          {/* ── Q17: how did the delivered cut do? ──────────────────────────── */}
          {request.status === "DELIVERED" && (
            <div className="flex flex-col gap-3">
              <DeliveredPerformance
                request={request}
                onLoadPerformance={onLoadPerformance}
              />
            </div>
          )}
          </div>
        )}
      </div>
    </SlideoutPanel>
  );
}

/**
 * ═══ THE THREE STATES, RENDERED — SEE `EditorRequestPerformanceDto` ════════
 * Fetches lazily, on open, exactly like `AssetDownloads`' capability minting
 * — never with the queue list. A MONOTONIC TOKEN, not a boolean `mounted`
 * flag (four earlier attempts at a guard like this were burned getting that
 * wrong elsewhere in this codebase — see
 * `editor-strict-mode-guards.component.test.tsx`): Strict Mode's simulated
 * unmount→remount would either latch a teardown-only flag false forever, or,
 * if re-armed on mount, let an abandoned first fetch commit anyway. A token
 * that only ever increases needs neither trick — the request that fires
 * checks its OWN number against the current one before writing state.
 *
 * ⚠️ NO CALLBACK ⇒ RENDERS NOTHING, not a guess. A harness or a caller that
 * never wires `onLoadPerformance` gets silence here, never a default state —
 * "never scheduled" is a CLAIM about the data, and this component makes it
 * only once it has actually asked.
 */
function DeliveredPerformance({
  request,
  onLoadPerformance,
}: {
  request: EditorRequestDto;
  onLoadPerformance?: (
    id: string,
  ) => Promise<EditorRequestPerformanceDto | null>;
}) {
  const t = useEditorT("marketplace");
  const [result, setResult] = useState<EditorRequestPerformanceDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadToken = useRef(0);
  useEffect(() => () => { loadToken.current += 1; }, []);

  useEffect(() => {
    if (!onLoadPerformance) return;
    const token = ++loadToken.current;
    const isStale = () => token !== loadToken.current;
    setLoading(true);
    setError(null);
    onLoadPerformance(request.id)
      .then((next) => {
        if (isStale()) return;
        if (!next) {
          setError(t("performance.failed"));
          return;
        }
        setResult(next);
      })
      .catch(() => {
        if (!isStale()) setError(t("performance.failed"));
      })
      .finally(() => {
        if (!isStale()) setLoading(false);
      });
  }, [onLoadPerformance, request.id, t]);

  if (!onLoadPerformance) return null;

  return (
    <div data-testid="editor-delivered-performance" className="flex flex-col gap-3">
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
        {t("performance.heading")}
      </span>
      {loading ? (
        <div
          data-testid="editor-performance-loading"
          className="flex items-center gap-2 text-body-sm text-themed-muted"
        >
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label={t("performance.checking")}
            size={16}
          />
          {t("performance.checking")}
        </div>
      ) : error ? (
        <p
          data-testid="editor-performance-error"
          className="text-body-sm text-[var(--color-danger)]"
        >
          {error}
        </p>
      ) : result?.state === "LIVE" ? (
        <ViewsOverTimeChart series={result.series} />
      ) : result?.state === "NOT_POSTED" ? (
        // ⚠️ NEVER a zero-valued chart here — this is exactly that. The edit
        // is done; the creator simply has not posted it, and that is not the
        // editor's shortfall to wear.
        <p
          data-testid="editor-performance-not-posted"
          className="text-body-sm text-themed-muted"
        >
          {t("performance.notPosted")}
        </p>
      ) : (
        <p
          data-testid="editor-performance-no-post"
          className="text-body-sm text-themed-muted"
        >
          {t("performance.noPost")}
        </p>
      )}
    </div>
  );
}

/**
 * ═══ THE DELIVERY UPLOAD ═══════════════════════════════════════════════════
 * Owner: the old control was a bare native `<input type="file">` rendering as
 * "Choose File | no file selected" — off-language against everything else in
 * the product, with no drag-and-drop, no filename, no size, and no progress.
 *
 * ⚠️ THIS IS A UI REPLACEMENT, NOT A SECOND UPLOAD PATH. The transport is
 * unchanged and still the only one: presign → direct PUT → mark delivered, in
 * `EditorMarketplaceView.onDeliver`. What changed is that step 2's PUT now runs
 * through `xhrPut` from `lib/upload/multipart-upload.ts` — the repo's existing
 * progress+cancel primitive — instead of a bare `fetch`, which cannot report
 * request-body progress in any shipping browser. Same endpoint, same
 * server-derived key, same three hops.
 *
 * ⚠️ NO CLIENT-SIDE SIZE LIMIT IS DECLARED HERE, DELIBERATELY. The cap is
 * `MAX_DELIVERY_BYTES` in `lib/editor/requests.ts`, which imports Prisma and so
 * cannot be reached from a client component. Restating "4 GB" as a second
 * literal is precisely the client-drifts-from-server failure this file's
 * `DEFAULT_MAX_ACTIVE_CLAIMS` docblock exists to prevent: the presign call is
 * the FIRST hop and refuses an oversized file before a single byte is sent, and
 * its message is surfaced verbatim. The file's size is shown so the editor can
 * see what they picked.
 *
 * ⛔ No spinner class — the banned idiom is repo-wide (guard:
 * `app/__tests__/boot-path-ripple-loader.test.tsx`, a TEXTUAL scan, which is
 * why this paragraph describes it rather than quoting it). The busy state is
 * `RippleLoader` plus a REAL bytes-transferred bar, the same honest-progress
 * pattern as `LessonAttachmentSlot`.
 */
/**
 * ⚠️ FOUR STATES, AND THEY MUST NOT LOOK ALIKE (owner, 2026-08-26: "the ui
 * should look differnet when a video is finally uploaded" … "loading bar then a
 * file attachement row or soemthign"). The box used to render ONE presentation
 * for all of them — the same dashed drop-zone with the same upload arrow, with
 * only the filename swapped in — so an editor watching a 152 MB transfer could
 * not tell picked from sending from done.
 *
 *   empty      → the dashed drop-zone. Unchanged.
 *   attached   → a settled file row: name, size, done mark, replace, remove.
 *   uploading  → the same row plus a REAL bytes bar, percent, and cancel.
 *   failed     → the same row in the danger tone, with "Try again". The file is
 *                deliberately KEPT: dropping back to `empty` after a 152 MB
 *                upload dies reads as "nothing happened", which is a lie.
 *
 * ⚠️ `uploading` SPLITS at 100%. The transport's last hop (mark delivered) runs
 * after the final byte lands, so the label changes to "Finishing delivery" —
 * delivering is a different action from uploading and the split is read off the
 * real transport, not invented to fill a gap.
 *
 * The hidden `<input>` is mounted in EVERY state, not just under the drop-zone,
 * which is what makes "Replace" one `htmlFor` instead of a second picker.
 */
function MultiDeliverPanel({ videoCount, priorPaths, busy, deliverable, onDeliver }: {
  videoCount: number;
  priorPaths: string[];
  busy: boolean;
  deliverable: boolean;
  onDeliver: (files: Array<File | null>, note: string | null, options: DeliverOptions) => void;
}) {
  const t = useEditorT("marketplace");
  const [files, setFiles] = useState<Array<File | null>>(() => Array.from({ length: videoCount }, () => null));
  const [note, setNote] = useState("");
  const [progress, setProgress] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const ready = files.every((file, index) => file !== null || Boolean(priorPaths[index]));
  return <div className="space-y-3 border border-[var(--hairline)] p-4" data-testid="editor-multi-deliver-form">
    <p className="text-body-sm text-themed">{t("deliver.multiIntro", { count: videoCount })}</p>
    {files.map((file, index) => <label key={index} className="block space-y-1 text-caption text-themed-dim">
      <span>{t("deliver.multiSlot", { count: index + 1 })}{priorPaths[index] && !file ? ` · ${t("deliver.keepPrevious")}` : ""}</span>
      <input type="file" accept="video/*" disabled={busy} aria-label={t("deliver.multiSlot", { count: index + 1 })} className="glass-input block w-full text-body-sm" onChange={(event) => {
        const next = event.target.files?.[0] ?? null;
        if (next && !next.type.startsWith("video/")) return;
        setFiles((current) => current.map((item, slot) => slot === index ? next : item));
      }} />
    </label>)}
    <textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder={t("deliver.multiNotePlaceholder")} className="glass-input w-full resize-none px-3 py-2 text-body-sm" />
    {busy && <p role="status" className="text-caption text-themed-muted">{t("deliver.multiUploading", { progress })}</p>}
    <div className="flex justify-end gap-2">
      {busy && <Button type="button" size="sm" variant="secondary" onClick={() => controller.current?.abort()}>{t("deliver.cancelUpload")}</Button>}
      <Button type="button" size="sm" variant="secondary" disabled={!ready || !deliverable || busy} onClick={() => {
        const next = new AbortController(); controller.current = next; setProgress(0);
        onDeliver(files, note.trim() || null, { priorPaths, signal: next.signal, onProgress: setProgress });
      }}>{t("deliver.multiCta", { count: videoCount })}</Button>
    </div>
  </div>;
}

function DeliverPanel({
  busy,
  deliverable,
  failed = false,
  onDeliver,
}: {
  busy: boolean;
  deliverable: boolean;
  /** The last attempt failed. The message itself is the `RowError` below. */
  failed?: boolean;
  onDeliver: (files: Array<File | null>, note: string | null, options: DeliverOptions) => void;
}) {
  const t = useEditorT("marketplace");
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [dragging, setDragging] = useState(false);
  const [pct, setPct] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const inputId = useId();

  const pick = useCallback((next: File | null) => {
    // A dropped file bypasses `accept`, so the same video-only filter is
    // applied by hand. Cheap, and it stops a 4 GB .zip starting a transfer that
    // the deliver route would reject at the end of it.
    if (next && !next.type.startsWith("video/")) return;
    setFile(next);
  }, []);

  const start = useCallback(() => {
    if (!file) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setPct(0);
    onDeliver([file], note.trim() || null, {
      onProgress: setPct,
      signal: controller.signal,
    });
  }, [file, note, onDeliver]);

  const phase = busy
    ? "uploading"
    : failed
      ? "failed"
      : file
        ? "attached"
        : "empty";

  // Bytes done is READ OFF the real percent (which is real `loaded / size` from
  // the PUT's progress event), not off a clock. It is rounded to the percent's
  // resolution and is not offered as anything finer.
  const sent = file ? Math.round((file.size * pct) / 100) : 0;
  const RowIcon =
    phase === "failed" ? AlertTriangle : phase === "attached" ? CheckCircle2 : FileVideo;
  // ⚠️ THE TWO BYTE SIZES REACH THE CATALOGUE ALREADY FORMATTED, as whole
  // `{sent}` / `{total}` tokens. Unit and figure do not sit in the same order
  // in every language, so the sentence is never assembled from the pieces here.
  const meta =
    phase === "uploading"
      ? pct >= 100
        ? t("deliver.finishing")
        : `${pct}% · ${t("deliver.sentOf", {
            sent: formatAssetBytes(sent),
            total: formatAssetBytes(file?.size ?? 0),
          })}`
      : phase === "failed"
        ? t("deliver.uploadFailedKept")
        : t("deliver.ready");

  return (
    <div
      data-testid="editor-deliver-form"
      className="flex flex-col gap-3 border border-[var(--hairline)] p-4"
    >
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
        {t("deliver.heading")}
      </span>

      {/* The picker itself. Hidden, never unmounted — every state above needs
          it, and it stays reachable by keyboard and by tests. */}
      <input
        id={inputId}
        type="file"
        accept="video/*"
        className="hidden"
        data-testid="editor-deliver-file"
        onChange={(e) => {
          pick(e.target.files?.[0] ?? null);
          // Reset so picking the SAME file twice in a row still fires change.
          e.target.value = "";
        }}
      />

      {phase === "empty" ? (
        /* The drop target. A `<label>` so a click opens the picker with no JS. */
        <label
          htmlFor={inputId}
          data-testid="editor-deliver-dropzone"
          data-dragging={dragging ? "true" : "false"}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            pick(e.dataTransfer?.files?.[0] ?? null);
          }}
          className={cn(
            "flex cursor-pointer flex-col items-center gap-1.5 border border-dashed px-4 py-6 text-center transition-colors",
            dragging
              ? "border-[var(--color-primary)] text-themed"
              : "border-[var(--border-strong)] text-themed-muted hover:text-themed",
          )}
        >
          <Upload className="h-5 w-5" aria-hidden="true" />
          <span className="text-body-sm font-medium text-themed">
            {t("deliver.dropzone")}
          </span>
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums text-themed-muted">
            {t("deliver.formats")}
          </span>
        </label>
      ) : (
        <div
          data-testid="editor-deliver-attachment"
          data-phase={phase}
          className={cn(
            "flex flex-col gap-2 border p-3",
            phase === "failed"
              ? "border-[var(--color-danger)]"
              : phase === "uploading"
                ? "border-[var(--color-primary)]"
                : "border-[var(--border-strong)]",
          )}
        >
          <div className="flex items-center gap-3">
            <RowIcon
              className={cn(
                "h-4 w-4 shrink-0",
                phase === "failed"
                  ? "text-[var(--color-danger)]"
                  : phase === "attached"
                    ? "text-[var(--color-success)]"
                    : "text-themed-muted",
              )}
              aria-hidden="true"
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span
                data-testid="editor-deliver-filename"
                className="truncate text-body-sm font-medium text-themed"
              >
                {file?.name ?? t("deliver.chosenFile")}
              </span>
              {/* The state change itself is announced — an editor watching a
                  152 MB upload should not have to guess where it got to. */}
              <span
                role="status"
                aria-live="polite"
                data-testid="editor-deliver-state"
                className={cn(
                  "text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums",
                  phase === "failed"
                    ? "text-[var(--color-danger)]"
                    : "text-themed-muted",
                )}
              >
                {formatAssetBytes(file?.size ?? 0)} · {meta}
              </span>
            </span>

            {phase === "uploading" ? (
              <button
                type="button"
                data-testid="editor-deliver-cancel"
                onClick={() => controllerRef.current?.abort()}
                aria-label={t("deliver.cancelAria")}
                className="inline-flex items-center justify-center p-1 text-themed-muted hover:text-themed"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1">
                <label
                  htmlFor={inputId}
                  data-testid="editor-deliver-replace"
                  className="cursor-pointer text-micro uppercase text-themed-muted hover:text-themed"
                >
                  {t("deliver.replace")}
                </label>
                <button
                  type="button"
                  data-testid="editor-deliver-remove"
                  onClick={() => {
                    setFile(null);
                    setPct(0);
                  }}
                  aria-label={t("deliver.removeAria")}
                  className="inline-flex items-center justify-center p-1 text-themed-muted hover:text-themed"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </span>
            )}
          </div>

          {phase === "uploading" && (
            <div
              data-testid="editor-deliver-progress"
              className="flex items-center gap-3"
            >
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label={t("deliver.uploadingAria")}
                size={14}
              />
              {/* REAL bytes transferred, straight from the PUT — not an animation. */}
              <span
                role="progressbar"
                aria-label={t("deliver.progressAria")}
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuetext={`${pct}%`}
                className="h-1.5 min-w-0 flex-1 overflow-hidden bg-black/10 dark:bg-white/15"
              >
                <span
                  className="block h-full bg-[var(--color-primary)] transition-[width] duration-200"
                  style={{ width: `${pct}%` }}
                />
              </span>
              <span className="text-micro tabular-nums text-themed-muted">
                {pct}%
              </span>
            </div>
          )}
        </div>
      )}

      <textarea
        rows={2}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t("deliver.notePlaceholder")}
        data-testid="editor-deliver-note"
        className="glass-input w-full resize-none px-3 py-2 text-body-sm"
      />

      <div className="flex items-center justify-end">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="editor-deliver-button"
          data-phase={phase}
          disabled={!deliverable || !file || busy}
          onClick={start}
        >
          {busy ? (
            <span className="inline-flex items-center gap-2">
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label={t("deliver.busy")}
                size={14}
              />
              {pct >= 100 ? t("deliver.finishingBusy") : t("deliver.busy")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-2">
              {phase === "failed" ? (
                <>
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                  {t("deliver.retry")}
                </>
              ) : (
                <>
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                  {t("deliver.cta")}
                </>
              )}
            </span>
          )}
        </Button>
      </div>
    </div>
  );
}

function DeliveredRow({
  request,
  onOpen,
}: {
  request: EditorRequestDto;
  /** Q17 — the whole card opens the slide-out, same interaction as the live
   *  rows (see `RowShell`'s docblock). */
  onOpen?: () => void;
}) {
  const t = useEditorT("marketplace");
  return (
    <RowShell testId="editor-delivered-row" onClick={onOpen}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RequestHeading request={request} />
        {/* The SAME chip the slide-out prints for this row — same function,
            same characters. That is the whole fix for the owner's report. */}
        <StatusTag request={request} testId="editor-delivered-badge" />
      </div>
      {request.deliveryNote && (
        <p className="whitespace-pre-wrap text-body-sm text-themed-muted">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed">
            {t("delivered.yourNote")}{" "}
          </span>
          {request.deliveryNote}
        </p>
      )}
      {/* Explicit keyboard path — see `RowShell`'s docblock on why the card
          itself is deliberately not a `role="button"` tab stop. */}
      {onOpen && (
        <div className="pt-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="editor-open-delivered"
            onClick={stopAnd(onOpen)}
          >
            <span className="inline-flex items-center gap-2">
              <Play className="h-3.5 w-3.5" aria-hidden="true" />{" "}
              {t("delivered.seePerformance")}
            </span>
          </Button>
        </div>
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
  const t = useEditorT("marketplace");
  const meta = editorRequestStateMeta(request);
  return (
    // The 2px inset edge is what a lapsed row wears instead of a tinted fill —
    // depth is structural in V2.1, and a wash behind body copy costs contrast.
    <RowShell testId="editor-lapsed-row" className={meta.edge}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <RequestHeading request={request} />
        <StatusTag request={request} testId="editor-lapse-badge" />
      </div>
      <p data-testid="editor-lapse-note" className="text-body-sm text-themed-muted">
        {meta.note(request)}
      </p>
      {request.mine && request.cancelReason === "DELIVERY_TIMEOUT" && (
        <p
          data-testid="editor-lapse-mine"
          className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-danger)]"
        >
          <UserX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{" "}
          {t("lapse.yourClaim")}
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

// `shortDate` LIVED HERE and is gone. Its one caller was the delivered chip's
// hand-written `Delivered ${shortDate(deliveredAt)}`; the date is now a suffix
// inside `statusChipLabel()` so the card and the slide-out print one string.
// A local copy here is exactly how a second wording gets back in.
