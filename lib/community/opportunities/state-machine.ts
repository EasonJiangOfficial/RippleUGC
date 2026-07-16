/**
 * lib/community/opportunities/state-machine.ts — the pure opportunity status /
 * slots transition evaluator (plan §8, F3).
 *
 * Called by `PATCH /api/community/opportunities/[id]` AFTER the opportunity row
 * is locked FOR UPDATE and its accepted-application count is derived under that
 * lock. Given the locked current state + the parsed patch, it returns the
 * LIFECYCLE column writes (status / slots / openedAt / moderatedAt / closeReason
 * / closedAt) and whether a post-commit fan-out should fire — or a 409 for an
 * illegal transition.
 *
 * Allowed transitions (everything else distinct → 409 `invalid_transition`):
 *   PENDING → OPEN     (approve; openedAt first time; fan-out iff openedAt null)
 *   PENDING → REJECTED (reject)
 *   REJECTED → OPEN    (re-approve; fan-out only if never opened before)
 *   OPEN → CLOSED      (manual close; closeReason=MANUAL)
 *   CLOSED → OPEN      (reopen; explicit only; requires slots room; NO re-fanout)
 *
 * Combined `{slots, status:"OPEN"}` applies the new slots FIRST, then evaluates
 * the reopen against it. A slots-only edit on an OPEN row whose new slots ≤
 * acceptedCount flips it to CLOSED/FULL; a slots edit never REOPENS a CLOSED
 * row. Pure + deterministic (inject `now`): unit-testable without a DB.
 */
import type { PatchOpportunityInput } from "./schemas";
import { deadlineDateToInstant } from "./deadline";

export interface OpportunityCurrentState {
  status: string;
  deadline: Date | null;
  slots: number | null;
  closeReason: string | null;
  openedAt: Date | null;
}

export type StatusEvaluation =
  | { kind: "error"; status: number; code: string }
  | { kind: "ok"; data: Record<string, unknown>; fanOut: boolean };

/**
 * Evaluate the status + slots lifecycle side of a PATCH. Editable display
 * fields (title/description/…) are handled separately by buildEditFields; this
 * function ONLY touches lifecycle columns.
 */
export function evaluateOpportunityPatch(
  current: OpportunityCurrentState,
  patch: PatchOpportunityInput,
  acceptedCount: number,
  moderatorUserId: string,
  now: Date = new Date(),
): StatusEvaluation {
  const data: Record<string, unknown> = {};

  // Slots applied FIRST (combined-patch rule) so a reopen/auto-close evaluates
  // against the NEW target, not the stale one.
  const hasSlotsEdit = patch.slots !== undefined;
  const newSlots = hasSlotsEdit ? (patch.slots as number) : current.slots;
  if (hasSlotsEdit) data.slots = patch.slots;

  const from = current.status;
  const target = patch.status;

  if (target !== undefined && target !== from) {
    // CJ-5 / codex CX-7: never (re)open past a non-null EFFECTIVE deadline.
    // Every transition TO OPEN (PENDING/REJECTED/CLOSED → OPEN) must honour the
    // deadline — previously only the accept path did, so an expired referral
    // could be reopened and first-open fan-out would notify members even though
    // browse filters hide it as expired. Combined-patch aware: a `deadline`
    // supplied in the SAME PATCH is the effective one (the schema guarantees a
    // supplied deadline is a future date, so a combined {deadline: future,
    // status: OPEN} succeeds); otherwise the stored deadline governs.
    if (target === "OPEN") {
      const effectiveDeadline =
        patch.deadline !== undefined
          ? deadlineDateToInstant(patch.deadline)
          : current.deadline;
      if (
        effectiveDeadline !== null &&
        effectiveDeadline.getTime() < now.getTime()
      ) {
        return { kind: "error", status: 409, code: "deadline_passed" };
      }
    }
    if (from === "PENDING" && target === "OPEN") {
      const firstOpen = current.openedAt === null;
      data.status = "OPEN";
      if (firstOpen) data.openedAt = now;
      data.moderatedAt = now;
      data.moderatedByUserId = moderatorUserId;
      data.closeReason = null;
      data.closedAt = null;
      return { kind: "ok", data, fanOut: firstOpen };
    }
    if (from === "PENDING" && target === "REJECTED") {
      data.status = "REJECTED";
      data.moderatedAt = now;
      data.moderatedByUserId = moderatorUserId;
      return { kind: "ok", data, fanOut: false };
    }
    if (from === "REJECTED" && target === "OPEN") {
      const firstOpen = current.openedAt === null;
      data.status = "OPEN";
      if (firstOpen) data.openedAt = now;
      data.moderatedAt = now;
      data.moderatedByUserId = moderatorUserId;
      data.closeReason = null;
      data.closedAt = null;
      return { kind: "ok", data, fanOut: firstOpen };
    }
    if (from === "OPEN" && target === "CLOSED") {
      data.status = "CLOSED";
      data.closeReason = "MANUAL";
      data.closedAt = now;
      return { kind: "ok", data, fanOut: false };
    }
    if (from === "CLOSED" && target === "OPEN") {
      // Explicit reopen ONLY. Requires room against the (possibly-edited) slots.
      if (newSlots !== null && newSlots <= acceptedCount) {
        return { kind: "error", status: 409, code: "slots_full" };
      }
      data.status = "OPEN";
      data.closeReason = null;
      data.closedAt = null;
      // openedAt preserved; permanent dedupe → NO re-fan-out.
      return { kind: "ok", data, fanOut: false };
    }
    return { kind: "error", status: 409, code: "invalid_transition" };
  }

  // No status change (absent or same-state). A slots edit that drops an OPEN
  // row's target to/below the accepted count auto-closes it FULL. A slots edit
  // on any non-OPEN row never changes status.
  if (from === "OPEN" && newSlots !== null && acceptedCount >= newSlots) {
    data.status = "CLOSED";
    data.closeReason = "FULL";
    data.closedAt = now;
  }
  return { kind: "ok", data, fanOut: false };
}
