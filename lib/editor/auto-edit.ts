/**
 * lib/editor/auto-edit.ts — THE OPTIONAL AUTOMATED EDITING STAGE: ITS STATE,
 * AND NOTHING ELSE.
 *
 * Owner, 2026-08-03: *"…that should be sent to the editor for an optional auto
 * editing stage, have a toggle for people to enable it."*
 *
 * ═══ WHAT THIS MODULE IS NOT ═══════════════════════════════════════════════
 * There is NO automated editing engine in this repository, and this unit does
 * not add one. No renderer, no ffmpeg, no external API, no metered dependency,
 * no queue worker. What is modelled here is the STATE and the HANDOFF: a
 * request can be MARKED as wanting an automated pass, and a future worker — or
 * a human editor — can move that mark forward through a closed set of
 * transitions. Everything downstream of "the mark exists" is deliberately
 * absent, because inventing a pipeline nobody specified is how you ship a
 * lifecycle that the real engine then cannot fit into.
 *
 * ═══ WHY IT IS A SECOND AXIS AND NOT NEW `status` VALUES ═══════════════════
 * The obvious-looking move is to add `AUTO_EDITING` to `EditRequest.status`.
 * It is wrong here, for reasons that are load-bearing rather than stylistic:
 *
 *   1. `status` IS THE POOL AND THE SWEEPS. Four indexes are keyed on it
 *      (`status,brandId`, `status,createdAt`, `status,claimDeadlineAt`,
 *      `status,deliveryDeadlineAt`) and both Q14 timeout sweeps select on it.
 *      A request parked in a fifth status is invisible to every one of them.
 *   2. THAT INVISIBILITY IS A TRAP WITH NO ENGINE BEHIND IT. The creator has
 *      already been charged 4 credits at submit. If auto-edit moved the request
 *      out of `AVAILABLE`, and the automated stage does not exist to move it
 *      back, the request sits forever: not in the human pool, not in any sweep,
 *      not refundable. Turning ON an optional convenience would silently strand
 *      a paid request. That is unacceptable, and it is the single fact that
 *      decided this design.
 *   3. The DB CHECK constraint `EditRequest_status_known` closes `status` to
 *      exactly four values, and `EditRequest_claim_coherent` cross-checks it
 *      against `editorUserId`. Widening those to carry an orthogonal concern
 *      would weaken two constraints that currently mean something precise.
 *
 * So `autoEditStage` is an ORTHOGONAL, ADVISORY column. The lifecycle in
 * `lib/editor/requests.ts` is untouched: an auto-edit request is created
 * `AVAILABLE` exactly like every other one, the claim CAS still governs it, and
 * the claim-timeout sweep still refunds it if nothing happens. Auto-edit can
 * therefore never make a request less safe than it is today — the worst case is
 * that the mark is ignored and a human edits it, which is precisely the
 * behaviour when the toggle is off.
 *
 * ═══ "MARKED FOR THE AUTOMATED STAGE FIRST" ════════════════════════════════
 * "First" is expressed as INTENT plus ORDER OF OPPORTUNITY, not as exclusion:
 * a PENDING request is badged for the automated stage and a worker may CAS it
 * to RUNNING at any time. If a human editor claims it before that happens, the
 * automated pass is moot and the stage becomes SKIPPED. Nobody is locked out,
 * nothing is stranded, and the human flow is bit-for-bit what it is today when
 * the toggle is off (stage `null`).
 */

/**
 * The stages of the optional automated pass.
 *
 * `null` — NOT the same as any of these. A request with `autoEdit = false` has
 * `autoEditStage = null`, and that pair is CHECK-constrained in the migration
 * so "the creator did not ask for this" is one fact, not two that can drift.
 */
export const AUTO_EDIT_STAGE = {
  /** Marked for the automated pass. Also still in the human pool. */
  PENDING: "PENDING",
  /** A worker has taken the automated pass. */
  RUNNING: "RUNNING",
  /** The automated pass produced something. Terminal. */
  COMPLETE: "COMPLETE",
  /** The automated pass gave up. Terminal — the human editor flow carries on. */
  FAILED: "FAILED",
  /** Superseded: a human editor claimed it first. Terminal. */
  SKIPPED: "SKIPPED",
} as const;

export type AutoEditStage =
  (typeof AUTO_EDIT_STAGE)[keyof typeof AUTO_EDIT_STAGE];

export const AUTO_EDIT_STAGES = Object.freeze(
  Object.values(AUTO_EDIT_STAGE),
) as ReadonlyArray<AutoEditStage>;

/** Stages from which nothing further can happen. */
export const TERMINAL_AUTO_EDIT_STAGES: ReadonlyArray<AutoEditStage> =
  Object.freeze([
    AUTO_EDIT_STAGE.COMPLETE,
    AUTO_EDIT_STAGE.FAILED,
    AUTO_EDIT_STAGE.SKIPPED,
  ]);

/**
 * THE TRANSITION TABLE. Derived from, and the single source of, every guard in
 * this module — a second hand-written list of "allowed froms" at a call site is
 * exactly how two rules drift apart.
 */
const ALLOWED_TRANSITIONS: Readonly<
  Record<AutoEditStage, ReadonlyArray<AutoEditStage>>
> = Object.freeze({
  // A worker takes it, a human takes it first, or it is rejected before it ever
  // ran (unsupported ingredients, say).
  [AUTO_EDIT_STAGE.PENDING]: [
    AUTO_EDIT_STAGE.RUNNING,
    AUTO_EDIT_STAGE.SKIPPED,
    AUTO_EDIT_STAGE.FAILED,
  ],
  // Once a worker holds it, only the worker's own outcome ends it. NOT
  // SKIPPED: a human claiming mid-run must not silently erase the fact that an
  // automated pass was running, and there is no cancellation channel to a
  // worker that does not exist yet.
  [AUTO_EDIT_STAGE.RUNNING]: [AUTO_EDIT_STAGE.COMPLETE, AUTO_EDIT_STAGE.FAILED],
  [AUTO_EDIT_STAGE.COMPLETE]: [],
  [AUTO_EDIT_STAGE.FAILED]: [],
  [AUTO_EDIT_STAGE.SKIPPED]: [],
});

/** Is `value` one of the five known stages? */
export function isAutoEditStage(
  value: string | null | undefined,
): value is AutoEditStage {
  if (!value) return false;
  return (AUTO_EDIT_STAGES as ReadonlyArray<string>).includes(value);
}

/**
 * THE INITIAL STAGE, derived from the toggle. This is the ONLY place the
 * toggle-to-stage mapping exists.
 *
 * ⚠️ OFF IS THE DEFAULT AND THE DEFAULT IS `null`. The owner called the stage
 * "optional" and asked for a toggle "for people to enable it" — enable, not
 * disable. An automated edit that ran because nobody opted OUT would be a
 * surprise performed on a creator's raw material, so the falsy/absent/undefined
 * input all resolve to `null` here rather than to PENDING.
 */
export function initialAutoEditStage(
  autoEdit: boolean | null | undefined,
): AutoEditStage | null {
  return autoEdit === true ? AUTO_EDIT_STAGE.PENDING : null;
}

/** Is this stage one nothing can follow? */
export function isTerminalAutoEditStage(stage: AutoEditStage): boolean {
  return TERMINAL_AUTO_EDIT_STAGES.includes(stage);
}

/**
 * May `from` become `to`?
 *
 * `null` is not a stage and has no transitions: a request whose creator did not
 * enable auto-edit can never be moved into the automated lifecycle after the
 * fact. Consent is recorded at submit and is not retroactively inferable.
 */
export function canTransitionAutoEditStage(
  from: AutoEditStage | null | undefined,
  to: AutoEditStage,
): boolean {
  if (!isAutoEditStage(from)) return false;
  if (!isAutoEditStage(to)) return false;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** Every stage that may legally follow `from`. Empty for `null` and terminals. */
export function nextAutoEditStages(
  from: AutoEditStage | null | undefined,
): ReadonlyArray<AutoEditStage> {
  if (!isAutoEditStage(from)) return [];
  return ALLOWED_TRANSITIONS[from];
}

/**
 * Is this request still waiting for its automated pass?
 *
 * The predicate a future auto-edit worker's pool read is built on, and the same
 * one the claim path uses to decide whether a human claim supersedes an
 * automated pass. One function, both readers.
 */
export function isAwaitingAutoEdit(
  stage: string | null | undefined,
): boolean {
  return stage === AUTO_EDIT_STAGE.PENDING;
}

/**
 * ═══ THE INVARIANT, AS A FUNCTION ══════════════════════════════════════════
 * `autoEdit === false  ⇔  autoEditStage === null`.
 *
 * Also CHECK-constrained in the migration. Both exist because they fail at
 * different times: this one turns a bad write into a test failure, that one
 * turns it into a rejected transaction even from a code path that never
 * imported this module.
 */
export function isAutoEditPairCoherent(row: {
  autoEdit: boolean;
  autoEditStage: string | null;
}): boolean {
  return row.autoEdit
    ? isAutoEditStage(row.autoEditStage)
    : row.autoEditStage === null;
}

/** Creator-facing copy for a stage. Never leaks a raw enum into the UI. */
export const AUTO_EDIT_STAGE_LABEL: Readonly<Record<AutoEditStage, string>> =
  Object.freeze({
    [AUTO_EDIT_STAGE.PENDING]: "Queued for an automatic first pass",
    [AUTO_EDIT_STAGE.RUNNING]: "Automatic first pass running",
    [AUTO_EDIT_STAGE.COMPLETE]: "Automatic first pass done",
    [AUTO_EDIT_STAGE.FAILED]: "Automatic pass didn't run — an editor will cut it",
    [AUTO_EDIT_STAGE.SKIPPED]: "An editor took it before the automatic pass",
  });
