/**
 * Notion-style creative-phase picker — pure option-list builder.
 *
 * Builds the option list rendered by `components/posts/StatusPicker.tsx`
 * (yes, the file is still named StatusPicker — it now drives the
 * creative-phase dropdown). Extracted to a pure helper so the option
 * shape can be unit tested without booting React or jsdom.
 *
 * Design contract:
 *
 *   1. The picker shows ALL CreativePhase values in PHASE_ORDER.
 *   2. There is NO transition matrix — any phase can be selected from any
 *      starting phase. The user is in control of their creative workflow;
 *      we don't gate moves the way the publishing pipeline does.
 *   3. The CURRENT phase is shown disabled (no-op transitions don't fire
 *      onSelect).
 *
 * The optimistic-mutation helpers (applyOptimisticPhase, rollbackPhase,
 * mergeWithPending, toastMessageForError) live here too so PostPlannerTable
 * and tests call the same pure functions.
 */

import {
  CREATIVE_PHASES,
  PHASE_ORDER,
  type CreativePhase,
} from "./creative-phase";
import { EDITOR_HOLD_PHASE } from "@/lib/posts/editor-hold";

/**
 * The ONE exception to "no transition matrix" (rule 2 above), and it is not a
 * workflow opinion: `EDITING` is the editor hold (lib/posts/editor-hold.ts).
 * Picking it by hand used to list the post on `/editing` as sent to an editor,
 * put it in that editor's queue, and hold it from publishing forever, with no
 * clips sent to anyone. The server now refuses the same move, so disabling the
 * option here is what keeps the client from offering what the server declines.
 */
const EDITOR_PHASE_REASON =
  "Send your clips to your editor to use this phase.";

// ─── Option shape ──────────────────────────────────────────────────────────

export interface PhaseOption {
  readonly phase: CreativePhase;
  /** True iff the user can click this option to move the post here. */
  readonly enabled: boolean;
  /** True iff this is the post's current phase. */
  readonly current: boolean;
  /** Tooltip explaining a disabled option. Undefined when enabled. */
  readonly disabledReason?: string;
}

/**
 * Build the full option list for a picker anchored on `current`.
 *
 * Pure function — no React, no DOM. Iterates PHASE_ORDER so the output
 * preserves the spec-defined display order. Every CreativePhase appears
 * exactly once.
 */
export function buildPickerOptions(current: CreativePhase): PhaseOption[] {
  return PHASE_ORDER.map<PhaseOption>((phase) => {
    const isCurrent = phase === current;
    const isEditorHold = phase === EDITOR_HOLD_PHASE;
    if (isCurrent) {
      return { phase, enabled: false, current: true, disabledReason: "Current phase" };
    }
    if (isEditorHold) {
      return {
        phase,
        enabled: false,
        current: false,
        disabledReason: EDITOR_PHASE_REASON,
      };
    }
    return { phase, enabled: true, current: false };
  });
}

/**
 * Flatten the options into a single ordered list of ENABLED phases, used
 * by the keyboard-nav handler to compute arrow-key jumps. Disabled
 * options are skipped so the focus ring never lands on something the
 * user can't pick.
 */
export function flattenEnabledOptions(
  options: ReadonlyArray<PhaseOption>,
): ReadonlyArray<CreativePhase> {
  const out: CreativePhase[] = [];
  for (const o of options) {
    if (o.enabled) out.push(o.phase);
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

// ─── Optimistic-mutation reducer + polling-race merge ──────────────────────
//
// Pulled out of PostPlannerTable so the table and the tests call the SAME
// pure helpers. Same shape as the legacy status-picker helpers — only the
// field name changes (status -> creativePhase).

export interface MutationPostShape {
  readonly id: string;
  /** Mirrors the API shape — server may serialize the enum as string. */
  readonly creativePhase?: string | null;
}

/**
 * Optimistic-write reducer. Returns a NEW posts array with the optimistic
 * phase applied + the previous phase for rollback bookkeeping. Returns
 * previousPhase=null when the call is a no-op (unknown post id or
 * next===current) so the caller can short-circuit without firing PATCH.
 */
export function applyOptimisticPhase<P extends MutationPostShape>(
  posts: ReadonlyArray<P>,
  postId: string,
  next: CreativePhase,
): {
  readonly posts: P[];
  readonly previousPhase: CreativePhase | null;
} {
  const previous = posts.find((p) => p.id === postId);
  if (!previous) return { posts: [...posts], previousPhase: null };
  // Treat null / missing as NOT_STARTED so the next render still shows the
  // user's click — the server default is NOT_STARTED so this matches what
  // the API will return on its next fetch.
  const prevPhase = coerceMutationPhase(previous.creativePhase);
  if (prevPhase === next) {
    return { posts: [...posts], previousPhase: null };
  }
  return {
    posts: posts.map((p) =>
      p.id === postId ? { ...p, creativePhase: next } : p,
    ),
    previousPhase: prevPhase,
  };
}

/**
 * Rollback reducer. Restores the row's phase to the snapshot taken at
 * applyOptimisticPhase time.
 */
export function rollbackPhase<P extends MutationPostShape>(
  posts: ReadonlyArray<P>,
  postId: string,
  previousPhase: CreativePhase,
): P[] {
  return posts.map((p) =>
    p.id === postId ? { ...p, creativePhase: previousPhase } : p,
  );
}

/**
 * Extract the toast message from a non-OK PATCH response body. The route
 * returns either a string `error` or an object `error` (zod fieldErrors,
 * 400) — we surface the string verbatim and fall back to a generic
 * message for everything else.
 */
export function toastMessageForError(body: unknown): string {
  if (
    body &&
    typeof body === "object" &&
    "error" in (body as Record<string, unknown>) &&
    typeof (body as { error: unknown }).error === "string" &&
    (body as { error: string }).error.trim()
  ) {
    return (body as { error: string }).error;
  }
  return "Couldn't change phase";
}

/**
 * Merge a freshly-fetched posts array with the local optimistic state. For
 * rows that currently have a PENDING mutation in flight, the LOCAL phase
 * wins — otherwise a stale poll response would clobber the optimistic
 * write and bounce the row back.
 *
 * Rows not in `pendingPostIds` are taken verbatim from `incoming`.
 */
export function mergeWithPending<P extends MutationPostShape>(
  incoming: ReadonlyArray<P>,
  local: ReadonlyArray<P>,
  pendingPostIds: ReadonlyMap<string, CreativePhase>,
): P[] {
  if (pendingPostIds.size === 0) return [...incoming];
  const localById = new Map<string, P>();
  for (const p of local) localById.set(p.id, p);
  return incoming.map((p) => {
    if (!pendingPostIds.has(p.id)) return p;
    const localRow = localById.get(p.id);
    if (!localRow) return p;
    return { ...p, creativePhase: localRow.creativePhase };
  });
}

// ─── Internal ──────────────────────────────────────────────────────────────

function coerceMutationPhase(raw: string | null | undefined): CreativePhase {
  if (typeof raw !== "string") return "NOT_STARTED";
  if ((CREATIVE_PHASES as ReadonlyArray<string>).includes(raw)) {
    return raw as CreativePhase;
  }
  return "NOT_STARTED";
}
