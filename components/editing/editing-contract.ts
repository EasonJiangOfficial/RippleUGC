/**
 * The CREATOR-facing editing wire shapes, plus the ONE rendering of them.
 *
 * Ported from V2's `components/editing/edit-request-dto.ts`,
 * `lib/editor/creator-request-state-meta.ts`, `lib/editor/deliveries.ts` and
 * `lib/editor/creator-request-queue.ts`, folded into one module: on main there
 * is exactly one surface reading these, and four files for four tiny pure
 * helpers is four files to keep in step.
 *
 * ═══ WHAT WAS CUT ON THE WAY OVER ══════════════════════════════════════════
 * Everything money-shaped, because main has no credits:
 *   · `creditsCharged` / `refundedAt` - the schema port (prod/v2-editing-
 *     schema) dropped both columns, so they are not on the wire to declare.
 *     Every state note that quoted a refund amount is reworded to state the
 *     outcome only.
 *   · `EditRequestGateDto` (plan / balance / requiredCredits /
 *     trialEditsRemaining) and the whole `auto-edit-plan-gate` refusal plate.
 *     Access on main is "do you have an assigned editor", answered SERVER-SIDE
 *     in app/editing/require-assigned-editor.ts, never by a credit balance.
 *   · `batchGroupId` - also dropped by the schema port, so "folders of batches"
 *     has no batch key to group on. Deliveries group by the DAY the cut came
 *     back instead, which needs no column at all.
 *   · `autoEdit` - dropped by the schema port too. Per the owner, auto editing
 *     IS the human editing loop, so every row on this page is one.
 *
 * Types plus pure functions. No `"use client"`, no imports, nothing to bundle.
 */

/**
 * Wider than `EditRequest.status` on purpose: the two timeout outcomes and a
 * voluntary withdrawal all land on the same CANCELLED row and mean three
 * different things to the person waiting on the video.
 */
export type EditingRequestState =
  | "AVAILABLE"
  | "CLAIMED"
  | "DELIVERED"
  | "TIMED_OUT_UNCLAIMED"
  | "TIMED_OUT_UNDELIVERED"
  | "WITHDRAWN"
  | "CANCELLED";

export interface EditingRequestDto {
  id: string;
  state: EditingRequestState;
  title: string | null;
  caption: string | null;
  /** The creator's brief to the editor. */
  notes: string | null;
  campaignId: string | null;
  /**
   * The video the job was based on. `EditRequest.referenceVideoId` is NOT NULL
   * in the schema port precisely because a request with no reference is one an
   * editor has to guess at; the type and the snapshot are what let the detail
   * view render it through the shared `VideoDetailBody` instead of a second
   * player. A missing snapshot renders as "no longer available", never a crash.
   */
  referenceVideoId: string;
  referenceVideoType: string | null;
  referenceVideoSnapshot: unknown;
  assets: ReadonlyArray<{
    id: string;
    kind: string;
    filename: string;
    sizeBytes: number;
  }>;
  claimDeadlineAt: string;
  deliveryDeadlineAt: string | null;
  claimedAt: string | null;
  deliveredAt: string | null;
  deliveryNote: string | null;
  /** True once `deliveredAssetPath` is set: there is a file to fetch. */
  hasDelivery: boolean;
  /**
   * The planner row this job is attached to, or null when it was raised
   * standalone from this page. ONE field, not V2's two: the schema port's
   * `EditRequest.scheduledPostId` is both "the row it was raised from" and
   * "the row the delivered cut was adopted onto".
   */
  scheduledPostId: string | null;
  reclaimCount: number;
  createdAt: string;
  /** Remake rounds, NEWEST FIRST, possibly capped by the server. */
  revisions?: ReadonlyArray<{
    id: string;
    revisionNumber: number;
    note: string;
    createdAt: string;
  }>;
  /** The TRUE round count, which may exceed `revisions.length`. */
  revisionCount?: number;
  editor: { id: string; name: string | null } | null;
}

export interface EditingCampaignDto {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
}

// ═══════════════════════════════════════════════════════════════════════════
// HOW EACH STATE READS
// ═══════════════════════════════════════════════════════════════════════════

export interface EditingStateMeta {
  readonly label: string;
  /** A theme text-colour class. Never a filled pill. */
  readonly tone: string;
  readonly note: (r: EditingRequestDto) => string;
}

export function shortDate(iso: string | null): string {
  if (!iso) return "an unknown date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "an unknown date";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** `1 clip` / `4 clips`. A hard-coded plural reads as a bug. */
export function countLabel(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * ⚠️ ONE ASSIGNED EDITOR, NOT A POOL. Every string below says "your editor",
 * singular, because that is what main has (`EditorAssignment`). The ported V2
 * copy described a marketplace ("open to the editor pool", "nobody claimed
 * it", "put it back in front of the editors") that does not exist here and
 * would have had creators waiting on competitive bidding that never happens.
 *
 * ⚠️ THE LABEL CARRIES THE MEANING, NOT THE TONE. Every note below says the
 * outcome in words, so the seven states stay apart in greyscale.
 *
 * No note mentions credits or a refund: there are none on main.
 */
export const EDITING_STATE_META: Record<EditingRequestState, EditingStateMeta> = {
  AVAILABLE: {
    label: "Waiting for your editor",
    tone: "text-themed-muted",
    note: (r) => `Sent to your editor on ${shortDate(r.createdAt)}.`,
  },
  CLAIMED: {
    label: "Editor working",
    tone: "text-[var(--link)]",
    note: (r) =>
      r.deliveryDeadlineAt
        ? `Your editor took this on, due back by ${shortDate(r.deliveryDeadlineAt)}.`
        : "Your editor took this on and is working on it.",
  },
  DELIVERED: {
    label: "Delivered",
    tone: "text-[var(--color-success)]",
    note: (r) =>
      r.deliveredAt
        ? `Your cut came back on ${shortDate(r.deliveredAt)}.`
        : "Your cut is ready.",
  },
  TIMED_OUT_UNCLAIMED: {
    label: "Cancelled: your editor did not start it",
    tone: "text-[var(--color-warning)]",
    note: () =>
      "Your editor did not start this in time, so it was cancelled. Send the clips again to put it back in front of them.",
  },
  TIMED_OUT_UNDELIVERED: {
    label: "Cancelled: editor did not deliver",
    tone: "text-[var(--color-warning)]",
    note: () =>
      "The editor who took this on did not deliver in time, so it was cancelled.",
  },
  WITHDRAWN: {
    label: "Withdrawn",
    tone: "text-themed-dim",
    note: () => "You withdrew this request.",
  },
  CANCELLED: {
    label: "Cancelled",
    tone: "text-themed-dim",
    note: () => "This request was cancelled.",
  },
};

/**
 * Late is DERIVED from the clock, never stored: a stored eighth state would
 * need a sweep to stamp it, and that sweep is a second clock free to disagree
 * with the deadline it came from. `deliveryDeadlineAt` is already on the wire.
 *
 * A malformed stamp is NOT late. Failing closed here means the worst case is
 * an overdue badge that appears slightly late, never one that libels an editor
 * who still had time because a date failed to parse.
 */
export function isEditingRequestLate(
  r: EditingRequestDto,
  now: Date = new Date(),
): boolean {
  if (r.state !== "CLAIMED" || !r.deliveryDeadlineAt) return false;
  const due = new Date(r.deliveryDeadlineAt).getTime();
  if (Number.isNaN(due)) return false;
  return due <= now.getTime();
}

// ═══════════════════════════════════════════════════════════════════════════
// THE QUEUE ORDER
// ═══════════════════════════════════════════════════════════════════════════

export type EditingAttention = "NEEDS_YOU" | "IN_FLIGHT" | "DONE";

export interface EditingQueueRow {
  readonly request: EditingRequestDto;
  readonly attention: EditingAttention;
}

/**
 * A delivered cut nobody has put on the planner is the one thing on this page
 * that is waiting on the CREATOR. An overdue job is too: the editor missed the
 * window, and only the creator can decide to keep waiting or withdraw.
 */
export function attentionOf(
  r: EditingRequestDto,
  now: Date = new Date(),
): EditingAttention {
  if (r.state === "DELIVERED") {
    return r.hasDelivery && !r.scheduledPostId ? "NEEDS_YOU" : "DONE";
  }
  if (r.state === "AVAILABLE") return "IN_FLIGHT";
  if (r.state === "CLAIMED") {
    return isEditingRequestLate(r, now) ? "NEEDS_YOU" : "IN_FLIGHT";
  }
  return "DONE";
}

const ATTENTION_ORDER: Record<EditingAttention, number> = {
  NEEDS_YOU: 0,
  IN_FLIGHT: 1,
  DONE: 2,
};

/** Needs-you first, then in flight, then finished. Newest first inside each. */
export function orderEditingQueue(
  requests: readonly EditingRequestDto[],
  now: Date = new Date(),
): EditingQueueRow[] {
  return requests
    .map((request) => ({ request, attention: attentionOf(request, now) }))
    .sort((a, b) => {
      const byAttention =
        ATTENTION_ORDER[a.attention] - ATTENTION_ORDER[b.attention];
      if (byAttention !== 0) return byAttention;
      return (
        new Date(b.request.createdAt).getTime() -
        new Date(a.request.createdAt).getTime()
      );
    });
}

/**
 * True while this job is holding a planner row back from publishing.
 * Mirrors lib/posts/editor-hold.ts: the row waits until the cut lands.
 */
export function holdsPlannerRow(r: EditingRequestDto): boolean {
  return (
    r.scheduledPostId !== null &&
    (r.state === "AVAILABLE" || r.state === "CLAIMED")
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE DELIVERIES LIBRARY
// ═══════════════════════════════════════════════════════════════════════════

export interface DeliveryFolder {
  /** Stable key: the ISO date the batch landed on, or "undated". */
  readonly key: string;
  readonly label: string;
  readonly items: readonly EditingRequestDto[];
}

/**
 * ⚠️ GROUPED BY THE DAY THE CUT CAME BACK, NOT BY A BATCH ID.
 *
 * V2 folded these into folders on `EditRequest.batchGroupId`, minted by a
 * bulk-send route (`POST /api/posts/batch-plan`) that does not exist on main;
 * the schema port dropped the column with it. The owner asked for "folders of
 * batches", and a day IS the batch a creator recognises: everything that
 * landed on Tuesday. It needs no column, so nothing can drift out of step.
 *
 * Only jobs with an actual file appear: this is the library of what came BACK.
 * The queue tab is where everything else lives.
 */
export function groupDeliveriesByDay(
  requests: readonly EditingRequestDto[],
): DeliveryFolder[] {
  const byDay = new Map<string, EditingRequestDto[]>();
  for (const r of requests) {
    if (r.state !== "DELIVERED" || !r.hasDelivery) continue;
    const stamp = r.deliveredAt ? new Date(r.deliveredAt) : null;
    const key =
      stamp && !Number.isNaN(stamp.getTime())
        ? stamp.toISOString().slice(0, 10)
        : "undated";
    const bucket = byDay.get(key);
    if (bucket) bucket.push(r);
    else byDay.set(key, [r]);
  }
  return [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .map(([key, items]) => ({
      key,
      label:
        key === "undated"
          ? "Delivered"
          : `Delivered ${shortDate(items[0]?.deliveredAt ?? null)}`,
      items,
    }));
}
