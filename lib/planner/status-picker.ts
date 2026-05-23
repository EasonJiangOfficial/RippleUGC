/**
 * Notion-style status picker — pure option-list builder.
 *
 * Builds the grouped option list rendered by `components/posts/StatusPicker.tsx`.
 * Extracted to a pure helper so the (un)disabled / permitted logic can be
 * unit tested without booting React or jsdom.
 *
 * Design contract (matches the spec for the planner picker):
 *
 *   1. The picker ALWAYS shows ALL 8 PostStatus values (so the user gets the
 *      full picture). Disabled options remain visible but greyed.
 *   2. Permitted-to-move-to statuses come from `validTransitionsFor(from,
 *      "user")` — the same matrix the API uses to validate the PATCH.
 *   3. PUBLISHING / PUBLISHED / PARTIALLY_PUBLISHED are ALWAYS disabled for
 *      the user (worker-controlled or terminal). Their tooltip explains why.
 *   4. The CURRENT status is shown disabled (no-op transitions aren't a
 *      valid action — see status-transitions.ts which treats `from === to`
 *      as invalid).
 *   5. Groups are presented in this order, matching the spec:
 *        - "To-do"           : PENDING_APPROVAL
 *        - "In progress"     : SCHEDULED, PUBLISHING
 *        - "Complete"        : PUBLISHED, PARTIALLY_PUBLISHED
 *        - "Failed/cancelled": FAILED, REJECTED, CANCELLED
 */

import {
  validTransitionsFor,
  type PostStatus,
} from "@/lib/posts/status-transitions";

// ─── Group definition ──────────────────────────────────────────────────────

export type StatusGroupId = "todo" | "in-progress" | "complete" | "failed";

export interface StatusGroupDef {
  readonly id: StatusGroupId;
  readonly label: string;
  readonly statuses: ReadonlyArray<PostStatus>;
}

/**
 * Group layout. ORDER MATTERS — this is the order the picker renders.
 *
 * The membership is intentionally exhaustive: every PostStatus appears in
 * exactly ONE group so the picker can never accidentally hide a status.
 */
export const STATUS_GROUPS: ReadonlyArray<StatusGroupDef> = [
  {
    id: "todo",
    label: "To-do",
    statuses: ["PENDING_APPROVAL"],
  },
  {
    id: "in-progress",
    label: "In progress",
    statuses: ["SCHEDULED", "PUBLISHING"],
  },
  {
    id: "complete",
    label: "Complete",
    statuses: ["PUBLISHED", "PARTIALLY_PUBLISHED"],
  },
  {
    id: "failed",
    label: "Failed / cancelled",
    statuses: ["FAILED", "REJECTED", "CANCELLED"],
  },
];

// ─── Option shape ──────────────────────────────────────────────────────────

export interface StatusOption {
  readonly status: PostStatus;
  /** True iff the user can click this option to move the post here. */
  readonly enabled: boolean;
  /** True iff this is the post's current status. */
  readonly current: boolean;
  /**
   * Hover tooltip explaining a disabled option. Undefined when enabled.
   * Pinned to short, user-facing copy — no internal jargon.
   */
  readonly disabledReason?: string;
}

export interface StatusOptionGroup {
  readonly id: StatusGroupId;
  readonly label: string;
  readonly options: ReadonlyArray<StatusOption>;
}

// ─── Tooltip copy ──────────────────────────────────────────────────────────

/**
 * Statuses the user can NEVER set directly via the planner picker — only the
 * worker writes these. Used both for the disabled flag and the tooltip.
 */
const WORKER_CONTROLLED: ReadonlySet<PostStatus> = new Set<PostStatus>([
  "PUBLISHING",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
]);

/**
 * Statuses NOT accepted by the planner's PATCH /api/posts/[id] route at the
 * zod schema level. Even when the user-transition matrix permits the move
 * (e.g. PENDING_APPROVAL → REJECTED), submitting through the planner picker
 * would 400 because rejecting a post correctly requires the dedicated
 * /reject endpoint (notification fan-out, atomic approval claim, etc.).
 *
 * Listed explicitly here so a future schema-widening only needs to drop
 * the entry from this set — the picker option enablement updates
 * automatically.
 */
const API_BLOCKED: ReadonlySet<PostStatus> = new Set<PostStatus>([
  // REJECTED requires the dedicated reject endpoint — see
  // app/api/posts/[id]/reject/route.ts for the proper flow (rejection
  // reason, brand authorization, notification).
  "REJECTED",
  // FAILED is worker-only via the matrix already; listed here for
  // belt-and-suspenders if the matrix is ever loosened.
  "FAILED",
]);

/**
 * Transitions whose PATCH-only realization would leave the post in an
 * inconsistent state. Codex-review-2 caught these:
 *
 *   - PENDING_APPROVAL -> SCHEDULED   skips publish-job enqueue + target
 *     fan-out (use POST /approve instead).
 *   - REJECTED -> SCHEDULED           same enqueue gap + needs scheduledAt.
 *   - FAILED -> SCHEDULED             route requires scheduledAt -> 400.
 *
 * Disabled in the picker; user should open the slideout for the full flow.
 */
type StatusTransitionKey = `${PostStatus}->${PostStatus}`;
const PATCH_INSUFFICIENT: ReadonlySet<StatusTransitionKey> =
  new Set<StatusTransitionKey>([
    "PENDING_APPROVAL->SCHEDULED",
    "REJECTED->SCHEDULED",
    "FAILED->SCHEDULED",
  ]);

/** True iff (from -> to) needs more than a bare-status PATCH to land safely. */
export function needsFullEditFlow(from: PostStatus, to: PostStatus): boolean {
  return PATCH_INSUFFICIENT.has(`${from}->${to}` as StatusTransitionKey);
}

/**
 * Reason copy. Kept in one place so the picker and any future audit tools
 * agree on the messaging.
 */
export function disabledReasonFor(
  status: PostStatus,
  current: PostStatus,
  permitted: ReadonlySet<PostStatus>,
): string | undefined {
  if (status === current) {
    return "Current status";
  }
  if (WORKER_CONTROLLED.has(status)) {
    // PUBLISHED / PARTIALLY_PUBLISHED are terminal-success; PUBLISHING is
    // mid-publish. From a user's POV the distinction doesn't matter — they
    // can't set any of these by hand.
    return status === "PUBLISHING"
      ? "Worker-controlled"
      : "Final state — set by the worker";
  }
  if (API_BLOCKED.has(status)) {
    // The matrix may permit (e.g. PENDING_APPROVAL → REJECTED) but the
    // generic PATCH endpoint doesn't. Point the user at the right flow.
    if (status === "REJECTED") {
      return "Use the reject button on the post for a full rejection";
    }
    if (status === "FAILED") {
      return "Worker-controlled";
    }
  }
  if (needsFullEditFlow(current, status)) {
    // Matrix says yes, but a bare PATCH would leave the post inconsistent.
    return "Open the post to schedule / approve";
  }
  if (!permitted.has(status)) {
    // Matrix says this transition isn't allowed from the current state.
    // Use a stable copy that doesn't change with the from-state so the
    // tooltip is predictable.
    return `Can't move from ${current} to ${status}`;
  }
  return undefined;
}

// ─── Builder ───────────────────────────────────────────────────────────────

/**
 * Build the full grouped option list for a picker anchored on `current`.
 *
 * Pure function — no React, no DOM. Iterates STATUS_GROUPS so the output
 * preserves the spec-defined display order. Every PostStatus appears
 * exactly once across the returned groups.
 *
 * Defensive: an unknown `current` (shouldn't happen — callers should coerce
 * upstream) yields a result with every option disabled. Better than
 * silently widening user permissions.
 */
export function buildPickerOptions(current: PostStatus): StatusOptionGroup[] {
  const permitted = new Set<PostStatus>(validTransitionsFor(current, "user"));

  return STATUS_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    options: group.statuses.map<StatusOption>((status) => {
      const isCurrent = status === current;
      // An option is enabled iff ALL of these hold:
      //   - It's NOT the current status (no-op)
      //   - It's NOT a worker-controlled state
      //   - It's NOT blocked by the planner's PATCH route (REJECTED — see
      //     API_BLOCKED above for the rationale)
      //   - It IS in the user matrix's valid-transitions list
      const enabled =
        !isCurrent &&
        !WORKER_CONTROLLED.has(status) &&
        !API_BLOCKED.has(status) &&
        !needsFullEditFlow(current, status) &&
        permitted.has(status);
      const reason = enabled
        ? undefined
        : disabledReasonFor(status, current, permitted);
      return {
        status,
        enabled,
        current: isCurrent,
        ...(reason ? { disabledReason: reason } : {}),
      };
    }),
  }));
}

// ─── Keyboard nav helper ───────────────────────────────────────────────────

/**
 * Flatten a grouped picker structure into a single ordered list of ENABLED
 * options, used by the keyboard-nav handler to compute arrow-key jumps.
 * Disabled options are skipped so the focus ring never lands on something
 * the user can't actually pick.
 */
export function flattenEnabledOptions(
  groups: ReadonlyArray<StatusOptionGroup>,
): ReadonlyArray<PostStatus> {
  const out: PostStatus[] = [];
  for (const g of groups) {
    for (const o of g.options) {
      if (o.enabled) out.push(o.status);
    }
  }
  return out;
}

/**
 * Compute the next index for arrow-key navigation. Wraps around (Notion-
 * style). Returns -1 if the list is empty.
 *
 *   delta = +1 for ArrowDown, -1 for ArrowUp.
 */
export function nextEnabledIndex(
  current: number,
  delta: 1 | -1,
  total: number,
): number {
  if (total <= 0) return -1;
  if (current < 0) {
    return delta > 0 ? 0 : total - 1;
  }
  return (current + delta + total) % total;
}
