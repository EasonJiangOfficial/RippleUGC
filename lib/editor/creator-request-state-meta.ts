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

/** `1 credit` / `4 credits` — a hard-coded plural reads as a bug to the person
 *  being told what their balance is. */
export function credits(n: number, noun = "credit"): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
