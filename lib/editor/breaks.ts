/**
 * Editor Pause/Resume "break" math — pure, side-effect-free, exhaustively
 * unit-testable. Powers the durable EditBreak table (Ultra Inc 8).
 *
 * A "break" is a NEW additive concept layered ON TOP of the editor sub-workflow
 * — it does NOT add an `editorState` value and never touches the footage state
 * machine. While a row is IN_PROGRESS the editor may Pause (open a break) and
 * Resume (close it). A paused post STAYS in the EDITING creative phase; only its
 * one OPEN break marks it paused.
 *
 * Net editing time for a session = (finish − start) − Σ closed breaks that
 * started within the session. This module computes those sums; the accumulated
 * cross-round total lives in ScheduledPost.editNetMs (written at FINISH).
 *
 * MONEY-FREE: only ever reasons about timestamps + counts.
 */

/** Minimal shape of a stored break the math needs. */
export interface BreakRow {
  startedAt: Date;
  endedAt: Date | null;
}

/** Per-session break summary derived from a post's break rows. */
export interface SessionBreakSummary {
  /** The single OPEN break (endedAt null), if the post is currently paused. */
  openBreak: BreakRow | null;
  /** Σ ms of CLOSED breaks that started within the session. */
  closedMs: number;
  /** Count of CLOSED breaks that started within the session. */
  closedCount: number;
}

/** Duration of one CLOSED break in ms, or null if malformed / negative. */
function closedBreakMs(row: BreakRow): number | null {
  if (!row.endedAt) return null;
  const ms = row.endedAt.getTime() - row.startedAt.getTime();
  if (!Number.isFinite(ms) || ms < 0) return null; // guard clock skew / bad data
  return ms;
}

/**
 * Summarize a post's break rows for the CURRENT session (breaks that started at
 * or after `sessionStartedAt` — i.e. this editing round; a revision cycle resets
 * `editStartedAt`, so prior rounds' breaks are naturally excluded). When
 * `sessionStartedAt` is null (never started) every break is out of scope for the
 * session sum, but an OPEN break is still surfaced.
 */
export function summarizeSessionBreaks(
  breaks: readonly BreakRow[],
  sessionStartedAt: Date | null,
): SessionBreakSummary {
  let openBreak: BreakRow | null = null;
  let closedMs = 0;
  let closedCount = 0;

  for (const row of breaks) {
    if (!row.endedAt) {
      // At most one open break is enforced by a partial unique DB index; if
      // somehow two exist, keep the earliest (deterministic).
      if (!openBreak || row.startedAt.getTime() < openBreak.startedAt.getTime()) {
        openBreak = row;
      }
      continue;
    }
    // Closed break — count it toward the session ONLY if the session has a start
    // and the break began at/after it. With no session start (defensive: never
    // started), NO closed break is in scope (matches the documented contract and
    // keeps a null-start FINISH from over-counting editBreakCount).
    if (!sessionStartedAt || row.startedAt.getTime() < sessionStartedAt.getTime()) {
      continue;
    }
    const ms = closedBreakMs(row);
    if (ms == null) continue;
    closedMs += ms;
    closedCount += 1;
  }

  return { openBreak, closedMs, closedCount };
}

/**
 * Net editing time for ONE session in ms:
 *   max(0, (finish − start) − Σ closed breaks in the session)
 * Returns 0 when `start` is missing (defensive — cannot finish before start).
 */
export function computeSessionNetMs(
  sessionStartedAt: Date | null,
  finishedAt: Date,
  closedBreakMs: number,
): number {
  if (!sessionStartedAt) return 0;
  const gross = finishedAt.getTime() - sessionStartedAt.getTime();
  const net = gross - closedBreakMs;
  if (!Number.isFinite(net) || net < 0) return 0;
  return net;
}

/** The mutable state a Pause/Resume transition is planned against. */
export interface BreakRowState {
  editorState: string;
  hasOpenBreak: boolean;
}

export type BreakAction = "PAUSE" | "RESUME";

export type BreakTransitionPlan =
  | {
      ok: true;
      /** true = no-op repeat (double-Pause / double-Resume) — write nothing. */
      idempotent: boolean;
      /** The write the route must perform when not idempotent. */
      op: "OPEN" | "CLOSE";
    }
  | { ok: false; status: 409; message: string };

/**
 * Plan a Pause/Resume transition. Pure.
 *
 * Guards:
 *   PAUSE  — only an IN_PROGRESS row may pause. A second Pause while already
 *            paused (open break present) is an idempotent no-op.
 *   RESUME — closes the open break. Resume with no open break is an idempotent
 *            no-op (the post is not paused). Requires IN_PROGRESS (you cannot
 *            resume a row that is no longer being edited).
 */
export function planBreakTransition(
  current: BreakRowState,
  action: BreakAction,
): BreakTransitionPlan {
  const { editorState, hasOpenBreak } = current;

  if (action === "PAUSE") {
    if (editorState !== "IN_PROGRESS") {
      return {
        ok: false,
        status: 409,
        message: "Only a video you're actively editing can be paused.",
      };
    }
    if (hasOpenBreak) {
      return { ok: true, idempotent: true, op: "OPEN" };
    }
    return { ok: true, idempotent: false, op: "OPEN" };
  }

  // action === RESUME
  if (!hasOpenBreak) {
    return { ok: true, idempotent: true, op: "CLOSE" };
  }
  if (editorState !== "IN_PROGRESS") {
    return {
      ok: false,
      status: 409,
      message: "This video is no longer being edited.",
    };
  }
  return { ok: true, idempotent: false, op: "CLOSE" };
}
