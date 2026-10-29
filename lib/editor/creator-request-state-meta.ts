/**
 * lib/editor/creator-request-state-meta.ts — ONE rendering of
 * `CreatorRequestState` (lib/editor/creator-requests.ts).
 *
 * Pulled out of `components/editing/PostEditRequestPanel.tsx`, which owned the
 * original `STATE_META`, so the `/auto-edit` deliveries page's per-item status
 * can render the SAME seven labels rather than a second hand-written switch.
 * `CreatorRequestState` is a closed union of seven values precisely because
 * Q14's two timeout outcomes and a voluntary withdrawal must not collapse into
 * one dishonest "cancelled" — see that module's docblock. A second copy of this
 * map is exactly how one surface drifts from the other's wording.
 *
 * Pure (a type import only) so it stays importable from a server component, a
 * client component, and a test with no session, no database, no S3.
 */
import type {
  CreatorRequestDto,
  CreatorRequestStateDto,
} from "@/components/editing/edit-request-dto";
import { EDIT_REQUEST_LATE_DECISION_GRACE_MS } from "@/lib/editor/windows";

export interface CreatorRequestStateMeta {
  readonly label: string;
  /** A Tailwind text-color utility/token — matches the tone token convention
   *  the rest of V2.1 uses (one pigment plus ok/warn/danger, never a raw hue). */
  readonly tone: string;
  readonly note: (r: CreatorRequestDto) => string;
}

export const CREATOR_REQUEST_STATE_META: Record<
  CreatorRequestStateDto,
  CreatorRequestStateMeta
> = {
  AVAILABLE: {
    label: "Waiting for an editor",
    tone: "text-themed-muted",
    note: (r) => `Open to the editor pool since ${shortDate(r.createdAt)}.`,
  },
  CLAIMED: {
    label: "Editor working",
    tone: "text-primary",
    note: (r) =>
      r.deliveryDeadlineAt
        ? `An editor claimed this, due back by ${shortDate(r.deliveryDeadlineAt)}.`
        : "An editor claimed this and is working on it.",
  },
  DELIVERED: {
    label: "Delivered",
    tone: "text-[var(--color-success)]",
    note: (r) =>
      r.deliveredAt
        ? `Your edit came back on ${shortDate(r.deliveredAt)}.`
        : "Your edit is ready.",
  },
  TIMED_OUT_UNCLAIMED: {
    label: "Refunded: nobody claimed it",
    tone: "text-[var(--color-warning)]",
    note: (r) =>
      r.creditsCharged > 0
        ? `No editor picked this up in time, so it was cancelled and ${credits(r.creditsCharged)} went back to your balance.`
        : "No editor picked this up in time, so it was cancelled.",
  },
  TIMED_OUT_UNDELIVERED: {
    label: "Refunded: editor didn't deliver",
    tone: "text-[var(--color-warning)]",
    note: (r) =>
      r.creditsCharged > 0
        ? `The editor who claimed this didn't deliver in time. It was cancelled and ${credits(r.creditsCharged)} went back to your balance.`
        : "The editor who claimed this didn't deliver in time, so it was cancelled.",
  },
  WITHDRAWN: {
    label: "Withdrawn",
    tone: "text-themed-dim",
    note: (r) =>
      r.creditsCharged > 0
        ? `You withdrew this request. ${credits(r.creditsCharged)} went back to your balance.`
        : "You withdrew this request.",
  },
  CANCELLED: {
    label: "Cancelled",
    tone: "text-themed-dim",
    note: () => "This request was cancelled.",
  },
};

// ═══════════════════════════════════════════════════════════════════════════
// THE LATE JOB — DERIVED, NOT AN EIGHTH STATE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ═══ ⚠️ WHY THERE IS NO `LATE` STATE, AND WHY THAT IS THE CHEAP ANSWER ═════
 * Owner, 2026-08-15: past the 24-hour deadline the CREATOR chooses — re-pool
 * for another editor, or cancel for a refund. The obvious move is an eighth
 * `CreatorRequestState`. It would be the wrong one, three times over:
 *
 *   · `CreatorRequestStateDto` is RESTATED in
 *     components/editing/edit-request-dto.ts, and `CREATOR_REQUEST_STATE_META`
 *     above is an EXHAUSTIVE `Record` over it — so an eighth value is a coupled
 *     edit across the DTO, this map, and the three client surfaces that index
 *     into it (PostEditRequestPanel, AutoEditQueue, AutoEditDeliveryFolders);
 *   · nothing would SET it. Lateness is a fact about the CLOCK, not about a
 *     transition, so a stored state would need a sweep to stamp it — a second
 *     clock free to disagree with the deadline it was derived from;
 *   · the data is ALREADY ON THE WIRE. `deliveryDeadlineAt` has been in the DTO
 *     since the queue existed, so the client can answer this itself.
 *
 * So lateness is DERIVED, here, once. `isLateClaim` in lib/editor/requests.ts
 * is a thin wrapper over this same function, which is what makes the server
 * accept a choice on exactly the jobs the page offers a choice for — one rule,
 * so there is no second one to drift.
 *
 * Pure, so it works in a client component, a server component and the worker.
 */
export function isEditRequestLate(
  state: string,
  deliveryDeadlineAt: string | Date | null,
  now: Date = new Date(),
): boolean {
  if (state !== "CLAIMED" || !deliveryDeadlineAt) return false;
  const due =
    deliveryDeadlineAt instanceof Date
      ? deliveryDeadlineAt.getTime()
      : new Date(deliveryDeadlineAt).getTime();
  // A malformed stamp is NOT late. Failing closed here means the worst case is
  // a choice offered slightly late, never a job yanked from an editor who still
  // had time because a date failed to parse.
  if (Number.isNaN(due)) return false;
  return due <= now.getTime();
}

/**
 * The copy for the creator's two buttons and the sentence above them.
 *
 * Lives beside the state labels rather than inside a component for the same
 * reason `CREATOR_REQUEST_STATE_META` does: three surfaces can show a late job,
 * and a second hand-written wording is how one of them starts promising
 * something the server does not do. The `repool` label deliberately does NOT
 * say "free" — the credits stay spent, and only the refund gives them back.
 */
export const LATE_CHOICE_COPY = {
  heading: "This edit is overdue",
  note: "The editor missed their 24-hour deadline. You choose what happens next.",
  repool: {
    label: "Find another editor",
    note: "Puts the job back in the pool. Your credits stay on it.",
  },
  refund: {
    label: "Cancel and refund",
    note: "Cancels the job and returns your credits.",
  },
  /** What happens if they do neither — stated up front, never as a surprise. */
  ifIgnored:
    "If you do nothing, we cancel it and refund you automatically after another 24 hours.",
} as const;

/**
 * THE CREDIT CLAUSES ARE TRUE ONLY WHEN MONEY MOVED (2026-10-23). Editing is
 * included in Pro and Max, so most requests carry `creditsCharged === 0` and
 * "Your credits stay on it" / "returns your credits" would describe a charge
 * that never happened. `LATE_CHOICE_COPY` above is the CHARGED wording; this
 * returns it as is when `creditsCharged > 0` and drops the clause at 0.
 */
export function lateChoiceCopy(creditsCharged: number) {
  if (creditsCharged > 0) return LATE_CHOICE_COPY;
  return {
    heading: LATE_CHOICE_COPY.heading,
    note: LATE_CHOICE_COPY.note,
    repool: {
      label: LATE_CHOICE_COPY.repool.label,
      note: "Puts the job back in the pool.",
    },
    refund: {
      label: "Cancel the job",
      note: "Cancels the job.",
    },
    ifIgnored: "If you do nothing, we cancel it automatically after another 24 hours.",
  } as const;
}

/** Remaining grace, named in hours so the creator sees a clock, not a slogan. */
export function lateChoiceIgnoredNote(
  deliveryDeadlineAt: string | Date | null,
  now: Date = new Date(),
  creditsCharged = 0,
): string {
  const copy = lateChoiceCopy(creditsCharged);
  const and = creditsCharged > 0 ? " and refund you" : "";
  if (!deliveryDeadlineAt) return copy.ifIgnored;
  const due =
    deliveryDeadlineAt instanceof Date
      ? deliveryDeadlineAt
      : new Date(deliveryDeadlineAt);
  if (Number.isNaN(due.getTime())) return copy.ifIgnored;
  const remainingMs =
    due.getTime() + EDIT_REQUEST_LATE_DECISION_GRACE_MS - now.getTime();
  if (remainingMs <= 0) {
    return `If you do nothing, we cancel it${and} automatically any moment now.`;
  }
  const hours = Math.max(1, Math.ceil(remainingMs / 3_600_000));
  return `If you do nothing, we cancel it${and} automatically in ${hours} hour${hours === 1 ? "" : "s"}.`;
}

/** `1 credit` / `4 credits` — a hard-coded plural reads as a bug to the person
 *  being told what their balance is. */
/**
 * The state's label, told truthfully. The two timeout states are labelled
 * "Refunded: ..." in the table above, which is only true when credits were
 * charged; an included edit that timed out refunded nothing.
 */
export function creatorRequestLabel(r: CreatorRequestDto): string {
  const meta = CREATOR_REQUEST_STATE_META[r.state];
  if (r.creditsCharged > 0) return meta.label;
  if (r.state === "TIMED_OUT_UNCLAIMED") return "Cancelled: nobody claimed it";
  if (r.state === "TIMED_OUT_UNDELIVERED") return "Cancelled: editor didn't deliver";
  return meta.label;
}

export function credits(n: number, noun = "credit"): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
