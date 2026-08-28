/**
 * lib/editor/editor-request-state-meta.ts — ONE editor-facing rendering of an
 * `EditRequest`'s state. The card, the slide-out and anything added later all
 * read this; nothing spells a status by hand.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * Owner, 2026-08-28, on one job seen twice in one moment: *"The component says
 * 'delivered' while the slide out says 'in progress'. Why do these contradict
 * each other? All this UI looks inconsistent."*
 *
 * They did contradict, and neither surface was lying about what it knew —
 * they were answering the question SEPARATELY:
 *
 *   · `DeliveredRow` wrote its own chip: `Delivered ${shortDate(deliveredAt)}`.
 *   · `LapsedRow` read a private `LAPSE_META` table two hundred lines up.
 *   · `EditorJobSlideout` had NO notion of a status at all. It rendered a
 *     deadline pill on a BINARY — `status === "AVAILABLE" ? claim : deliver` —
 *     so every non-open job got the DELIVERY clock. A delivered job has no
 *     delivery deadline left to run, `remainingMs` came back `null`, and the
 *     countdown's honest label for "no clock" is "In progress". The chip was
 *     right, the pill was right about its own input, and the pair was wrong.
 *
 * Three answers, no reconciler. This module is the reconciler: a state in the
 * database gets exactly ONE name, ONE tone and ONE icon, and the same
 * `statusChipLabel()` string is what every surface prints.
 *
 * ⚠️ `live` IS THE HALF THAT FIXES THE BUG. A countdown is a claim about a
 * clock that still decides something. Only `AVAILABLE` and `CLAIMED` have one.
 * Surfaces gate the countdown on this flag rather than on their own guess at
 * which statuses are finished — that guess is what produced "IN PROGRESS" on a
 * delivered job. `components/editing/EditingJobsList.tsx` had already reached
 * the same rule independently via `showJobProgress`; this is that rule, once,
 * for the marketplace lane.
 *
 * ═══ WHY NOT `creator-request-state-meta.ts` ═══════════════════════════════
 * That file is the CREATOR's voice for the same rows — "Waiting for an editor",
 * "Editor working". "You are editing" and "Editor working" are the two halves
 * of one sentence and each side reads its own. Same split, same reason, as
 * `EDITOR_STATE_LABEL` beside `CREATOR_EDITING_STATE_META` in
 * lib/editing/jobs-list.ts. What must NOT fork is either side against ITSELF,
 * which is what this file prevents and what
 * `__tests__/editor-request-status-single-source.guard.test.ts` enforces.
 *
 * ═══ DESIGN LANGUAGE ═══════════════════════════════════════════════════════
 * docs/design/ripple-v2-visual-spec.md § Status: *"typographic — 7px square dot
 * + micro mono label in the status color. Never a filled pill. Tag variant: 1px
 * current-color border, 2px radius, transparent fill."* So a STATE wears the
 * bordered tag, in the status colour, mono micro caps — one shape, every
 * surface. The filled countdown pill is a DEADLINE, not a state, and it is the
 * one thing the spec's "never a filled pill" does not govern (the owner asked
 * for it loud on 2026-08-27: *"green with enough time, yellow with ok time,
 * then red if time is running out"*). Keeping the two shapes apart is what
 * stops a reader mistaking a clock for a state.
 *
 * NOTION-LAYER.md § Status: *"Semantic colours. Unchanged, and they track VALUE
 * not label."* Hence success only on DELIVERED, warning on the refunded
 * timeout, danger on the dropped claim — and never `--color-primary`, which the
 * spec reserves for the one action per view.
 *
 * Pure: no React, no lucide, no Prisma, no `next/*`. The icon is returned as a
 * SEMANTIC KEY and the component picks the glyph, the same discipline
 * `jobTint` uses for its tokens, so this stays importable from a server
 * component, a client component and a node test alike.
 */

/**
 * The six states an `EditRequest` can be in as an EDITOR sees it.
 *
 * ⚠️ NOT A NEW LIFECYCLE. The column is still the four values
 * AVAILABLE / CLAIMED / DELIVERED / CANCELLED. `CANCELLED` fans out into three
 * here on `cancelReason` for exactly the reason `lib/editor/request-queue.ts`
 * carries that column verbatim: "nobody claimed it" and "an editor claimed it
 * and never delivered" are different stories and a shared grey row tells
 * neither. `editorRequestState()` is the whole of the fan-out; nothing else
 * reads `cancelReason` to decide a label.
 */
export type EditorRequestState =
  | "AVAILABLE"
  | "CLAIMED"
  | "DELIVERED"
  | "CLAIM_TIMEOUT"
  | "DELIVERY_TIMEOUT"
  | "CANCELLED";

/** A glyph name. The renderer owns the icon set; this module owns the meaning. */
export type EditorStatusIcon =
  | "inbox"
  | "clock"
  | "check"
  | "hourglass"
  | "userX"
  | "alert";

/** The facts a status is derived from. Structural, so both the wire DTO
 *  (ISO strings) and the read-model row (`Date`s) satisfy it unchanged. */
export interface EditorRequestStatusFacts {
  readonly status: string;
  readonly cancelReason: string | null;
  readonly deliveredAt: string | Date | null;
  readonly mine: boolean;
}

export interface EditorRequestStateMeta {
  /** The ONE name for this state. Never re-worded at a call site. */
  readonly label: string;
  /** A token-backed text colour. Never a raw hex, never `--color-primary`. */
  readonly tone: string;
  /** The row's 2px status edge, or "" for a state that does not wear one.
   *  ⚠️ MUST be an inset box-shadow, never `border-l-2`: `.surface-card` sets
   *  the `border` SHORTHAND from a later `@layer utilities` rule and silently
   *  overwrites it. Measured, the hard way. */
  readonly edge: string;
  readonly icon: EditorStatusIcon;
  /** The sentence under the chip. `mine` flips person where it matters. */
  readonly note: (r: EditorRequestStatusFacts) => string;
  /**
   * TRUE ⇒ a deadline still decides something, so a surface MAY render a
   * countdown. FALSE ⇒ it must not. See this module's docblock: rendering a
   * clock on a finished job is the whole defect.
   */
  readonly live: boolean;
  /** Which clock binds while `live`. Meaningless when `live` is false. */
  readonly clock: "claim" | "deliver" | null;
}

export const EDITOR_REQUEST_STATE_META: Record<
  EditorRequestState,
  EditorRequestStateMeta
> = {
  AVAILABLE: {
    label: "Open to claim",
    tone: "text-themed-muted",
    edge: "",
    icon: "inbox",
    note: () => "Anyone in your scope can take this. First to claim owns it.",
    live: true,
    clock: "claim",
  },
  CLAIMED: {
    // The same words lib/editing/jobs-list.ts gives the editor for the other
    // lane's EDITOR_WORKING. One product, one voice.
    label: "You are editing",
    // Neutral, not the accent: spec § 6 keeps Klein for the ONE action per
    // view, and a status marker wearing it makes an unactionable row look
    // like the actionable one.
    tone: "text-themed",
    edge: "",
    icon: "clock",
    note: () => "You claimed this. Deliver the cut before the deadline.",
    live: true,
    clock: "deliver",
  },
  DELIVERED: {
    label: "Delivered",
    tone: "text-[var(--color-success)]",
    edge: "",
    icon: "check",
    note: () => "You handed this back. It no longer counts toward your limit.",
    live: false,
    clock: null,
  },
  CLAIM_TIMEOUT: {
    // warn — Day #8A5A00 5.68:1, Night #E2C14B 11.34:1.
    label: "Expired: nobody claimed it",
    tone: "text-[var(--color-warning)]",
    edge: "shadow-[inset_2px_0_0_var(--color-warning)]",
    icon: "hourglass",
    note: () =>
      "This sat in the pool until its claim window ran out. No editor took it, and the creator was refunded.",
    live: false,
    clock: null,
  },
  DELIVERY_TIMEOUT: {
    // danger — Day #BE123C 6.02:1, Night #F26D7E 6.89:1.
    label: "Dropped: claimed, never delivered",
    tone: "text-[var(--color-danger)]",
    edge: "shadow-[inset_2px_0_0_var(--color-danger)]",
    icon: "userX",
    note: (r) =>
      r.mine
        ? "You claimed this and the delivery window ran out before it came back. It was cancelled and the creator was refunded."
        : "An editor claimed this and the delivery window ran out. It was cancelled and the creator was refunded.",
    live: false,
    clock: null,
  },
  CANCELLED: {
    label: "Cancelled",
    tone: "text-themed-dim",
    edge: "shadow-[inset_2px_0_0_var(--border-strong)]",
    icon: "alert",
    note: () => "This request was cancelled.",
    live: false,
    clock: null,
  },
};

/**
 * Which state a row is in. The ONLY place `status` and `cancelReason` are read
 * together to reach a label.
 *
 * ⚠️ AN UNKNOWN `status` FROM A NEWER SERVER FALLS TO `CANCELLED`, not to a
 * live state. Failing to the terminal side means the worst case is a finished
 * job shown without a clock; failing the other way puts a running countdown on
 * a job nobody can work, which is the bug this module exists to end.
 */
export function editorRequestState(
  r: Pick<EditorRequestStatusFacts, "status" | "cancelReason">,
): EditorRequestState {
  switch (r.status) {
    case "AVAILABLE":
    case "CLAIMED":
    case "DELIVERED":
      return r.status;
    case "CANCELLED":
      if (r.cancelReason === "CLAIM_TIMEOUT") return "CLAIM_TIMEOUT";
      if (r.cancelReason === "DELIVERY_TIMEOUT") return "DELIVERY_TIMEOUT";
      return "CANCELLED";
    default:
      return "CANCELLED";
  }
}

export function editorRequestStateMeta(
  r: Pick<EditorRequestStatusFacts, "status" | "cancelReason">,
): EditorRequestStateMeta {
  return EDITOR_REQUEST_STATE_META[editorRequestState(r)];
}

/**
 * THE string a status chip prints, anywhere it is printed.
 *
 * `DELIVERED` carries its date because the editor's own question about a
 * finished job is "when did I hand that back?" — but the date is a SUFFIX on
 * the one label, not a second wording, so the card and the slide-out print the
 * identical characters. A delivered row with no stamp says just "Delivered"
 * rather than inventing a day.
 */
export function statusChipLabel(r: EditorRequestStatusFacts): string {
  const state = editorRequestState(r);
  const { label } = EDITOR_REQUEST_STATE_META[state];
  if (state !== "DELIVERED" || !r.deliveredAt) return label;
  const on = shortDate(r.deliveredAt);
  return on ? `${label} ${on}` : label;
}

/** `Aug 27` in the VIEWER's zone, or `null` if the stamp will not parse. */
function shortDate(at: string | Date): string | null {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
