/**
 * ULTRA Drive READY-folder import linkage — the RUGC code matcher (Inc 8,
 * ultra-workflow-v2.md §1 / Phase E).
 *
 * The editor exports the finished cut into the campaign's Drive READY folder
 * with the row's RUGC code at the START of the filename (SOP). The drive-watch
 * worker imports the file and — for ULTRA folders ONLY — matches it to its
 * script-row ScheduledPost by that code BEFORE any legacy caption slot-fill,
 * then attaches the video and flips the row into the VA approval queue
 * (status PENDING_APPROVAL + creativePhase FEEDBACK + editorState DONE).
 *
 * FAIL-CLOSED: no parsable code, no candidate row, >1 candidate rows
 * (cuid-prefix collision), a wrong-campaign candidate, or a row that is no
 * longer attachable (already filled / decided) all produce a HOLD verdict —
 * the video is imported (dedupe marker set) but NEVER guess-attached.
 *
 * RUGC code contract (lib/editor/pool.ts `rugcCode`): the code is DERIVED, not
 * stored — `RUGC-` + the first 6 chars of the ScheduledPost cuid, uppercased
 * for display. cuids are lowercase [a-z0-9], so the DB lookup lowercases the
 * parsed code and queries `id startsWith`.
 *
 * Everything here is PURE (no prisma / queue / Redis import) so it unit-tests
 * in-memory — the same pattern as lib/drive/slot-fill.ts. The prisma-backed
 * executor lives in lib/drive/ready-attach.ts.
 */

// ─── Filename code parsing ───────────────────────────────────────────────────

/**
 * Anchored, case-insensitive filename match per the editor SOP: the filename
 * STARTS WITH the code. Tolerates `-`, `_`, a space, or nothing between
 * "RUGC" and the 6 code chars; requires a NON-alphanumeric boundary after the
 * 6 chars so a 7-char id prefix can never silently truncate-match. The file
 * extension is irrelevant — the match is anchored at the start.
 */
export const RUGC_FILENAME_RE = /^RUGC[-_ ]?([A-Za-z0-9]{6})(?![A-Za-z0-9])/i;

/**
 * Parse the RUGC code out of a raw Drive file name. Returns the 6 code chars
 * UPPERCASED (display form), or null when the filename does not start with a
 * well-formed code.
 */
export function parseRugcCode(fileName: string): string | null {
  const match = RUGC_FILENAME_RE.exec(fileName.trim());
  return match ? match[1].toUpperCase() : null;
}

// ─── Candidate query (arg shapes pinned by tests, prisma-free) ───────────────

/**
 * Row statuses the attach may claim. Fresh / in-edit script rows sit at
 * SCHEDULED (videoId null keeps them unpublished — rail B9); a
 * REQUEST_REVISION row sits at PENDING_APPROVAL with its video cleared.
 * Everything else (published / cancelled / failed) is NOT attachable → hold.
 */
export const ATTACHABLE_ROW_STATUSES = [
  "SCHEDULED",
  "PENDING_APPROVAL",
] as const;

export type AttachableRowStatus = (typeof ATTACHABLE_ROW_STATUSES)[number];

/**
 * The (creativePhase, editorState) pairs a VIDEOLESS Ultra script row
 * legitimately passes through — derived from the real production flow:
 *
 *   • NOT_STARTED / NOT_STARTED — script-drop (lib/ultra/script-drop.ts)
 *     creates the row (creativePhase default + editorState default).
 *   • EDITING / IN_PROGRESS — the shared-pool ACCEPT (lib/editor/pool.ts
 *     `acceptEditTask`); Ultra rows have no creator FILMING→HAND_OFF click,
 *     so accept IS the phase entry.
 *   • EDITING / NOT_STARTED — a VA NEEDS_CHANGES revision (lib/footage/workflow
 *     `planFootageTransition` REQUEST_REVISION, applied by
 *     lib/va/brand-decision) resets it here before the editor re-accepts.
 *   • FEEDBACK / DONE — SUBMIT-BEFORE-POLL (Inc 6b): the editor pool submit
 *     (app/api/editor/tasks/[id]/submit → lib/editor/pool-submit.ts) drives the
 *     post to FEEDBACK/DONE WITHOUT attaching a video — the route doc itself
 *     says the row "fully reach[es] the queue once the Inc-8 READY import
 *     attaches the video". An editor who uploads to READY then clicks Done
 *     before the 2-min poll lands here; holding it would strand the delivery
 *     forever (the dedupe marker blocks a rename-and-retry).
 *
 * "ALREADY DELIVERED" IS KEYED OFF videoId, NOT PHASE: a row with videoId set
 * hits the matcher's `already-filled` hold and the CAS `videoId: null` guard
 * regardless of phase. This whitelist only rejects phases a videoless awaiting
 * row can never legitimately hold: creator-side FILMING (script rows never
 * film), terminal POSTED / ERROR, and impossible combos (EDITING/DONE,
 * NOT_STARTED/IN_PROGRESS, FEEDBACK without DONE). Enforced in BOTH the matcher
 * (wrong-phase → fail-closed hold) AND the attach compare-and-set, where it is
 * an OR of ALL four pairs so a benign transition WITHIN the whitelist between
 * the match read and the CAS still attaches (see attachCasArgs).
 *
 * NOT_STARTED/NOT_STARTED is kept attachable ON PURPOSE: an editor may export a
 * finished cut to Drive WITHOUT first clicking ACCEPT in the pool (the import's
 * `editTaskSubmitArgs` already flips a never-accepted AVAILABLE task to
 * SUBMITTED), so a fresh row must still be fillable.
 */
export const ATTACHABLE_PHASE_STATES = [
  { creativePhase: "NOT_STARTED", editorState: "NOT_STARTED" },
  { creativePhase: "EDITING", editorState: "NOT_STARTED" },
  { creativePhase: "EDITING", editorState: "IN_PROGRESS" },
  { creativePhase: "FEEDBACK", editorState: "DONE" },
] as const;

/**
 * The CreativePhase values a matched row can carry (the whitelist's
 * creativePhases). Kept as a literal union — all are real `CreativePhase` enum
 * members — so the CAS where clause stays assignable to Prisma without importing
 * the generated enum (this module is deliberately prisma-import-free).
 */
export type AttachableCreativePhase = "NOT_STARTED" | "EDITING" | "FEEDBACK";

/** True only for a (creativePhase, editorState) pair in ATTACHABLE_PHASE_STATES. */
export function isAttachablePhaseState(
  creativePhase: string,
  editorState: string,
): boolean {
  return ATTACHABLE_PHASE_STATES.some(
    (s) => s.creativePhase === creativePhase && s.editorState === editorState,
  );
}

export interface CodeCandidateQueryArgs {
  readonly where: {
    readonly userId: string;
    /** cuids are lowercase — the parsed code is lowercased for the lookup. */
    readonly id: { readonly startsWith: string };
    /** Script rows only: minted by the ultra script-drop cron. */
    readonly ultraScriptDroppedAt: { readonly not: null };
  };
  readonly select: {
    readonly id: true;
    readonly campaignId: true;
    readonly videoId: true;
    readonly status: true;
    /** Needed so the matcher can fail-closed on a wrong editing phase. */
    readonly creativePhase: true;
    readonly editorState: true;
    readonly hashtags: true;
  };
  readonly take: number;
}

/**
 * findMany args for "the script rows of this creator whose id starts with the
 * parsed code". Scoped to the folder owner's userId + ultraScriptDroppedAt so
 * only Ultra script rows can ever match. take 3: one row = a match, two rows
 * prove ambiguity (fail-closed), a third is only for the log.
 */
export function codeCandidateQueryArgs(
  userId: string,
  code: string,
): CodeCandidateQueryArgs {
  return {
    where: {
      userId,
      id: { startsWith: code.toLowerCase() },
      ultraScriptDroppedAt: { not: null },
    },
    select: {
      id: true,
      campaignId: true,
      videoId: true,
      status: true,
      creativePhase: true,
      editorState: true,
      hashtags: true,
    },
    take: 3,
  };
}

// ─── Match verdict ───────────────────────────────────────────────────────────

export interface ScriptRowCandidate {
  readonly id: string;
  readonly campaignId: string | null;
  readonly videoId: string | null;
  readonly status: string;
  readonly creativePhase: string;
  readonly editorState: string;
  readonly hashtags: string | null;
  readonly description?: string | null;
}

export type ReadyHoldReason =
  | "no-code" // filename does not start with a parsable RUGC code
  | "no-candidate" // no script row of this creator matches the code
  | "ambiguous" // >1 rows share the 6-char id prefix — never guess
  | "campaign-mismatch" // the row belongs to a DIFFERENT campaign than this folder
  | "already-filled" // the row already holds a video — never overwrite
  | "not-attachable" // the row is in a terminal / non-claimable status
  | "wrong-phase" // the row's phase is outside the videoless-awaiting whitelist
  | "attach-conflict" // the atomic CAS matched 0 rows (concurrent mutation)
  | "no-targets"; // neither the row nor the folder yields a publishable target

export type ReadyMatchVerdict =
  | { readonly kind: "match"; readonly row: ScriptRowCandidate }
  | {
      readonly kind: "hold";
      readonly reason: Exclude<ReadyHoldReason, "attach-conflict" | "no-targets">;
      readonly detail: string;
    };

/**
 * Decide whether a READY file may attach to a script row. FAIL-CLOSED on
 * every ambiguity — a hold verdict imports the Video but attaches nothing.
 *
 * `folderCampaignId` guards the wrong-folder drop: the code lookup is
 * user-scoped (the code identifies the row globally), but attaching would
 * stamp THIS folder's target accounts onto the row — a row from another
 * campaign must therefore hold rather than post to the wrong brand's accounts.
 */
export function matchReadyFileToScriptRow(
  candidates: ReadonlyArray<ScriptRowCandidate>,
  code: string | null,
  folderCampaignId: string,
): ReadyMatchVerdict {
  if (!code) {
    return {
      kind: "hold",
      reason: "no-code",
      detail: "Filename does not start with a RUGC-<code> prefix.",
    };
  }
  if (candidates.length === 0) {
    return {
      kind: "hold",
      reason: "no-candidate",
      detail: `No script row of this creator matches code RUGC-${code}.`,
    };
  }
  if (candidates.length > 1) {
    return {
      kind: "hold",
      reason: "ambiguous",
      detail: `${candidates.length} script rows share the RUGC-${code} id prefix — refusing to guess.`,
    };
  }
  const row = candidates[0];
  if (row.campaignId !== folderCampaignId) {
    return {
      kind: "hold",
      reason: "campaign-mismatch",
      detail: `Row ${row.id} belongs to campaign ${row.campaignId ?? "none"}, not this folder's campaign — refusing to attach the wrong brand's accounts.`,
    };
  }
  if (row.videoId !== null) {
    return {
      kind: "hold",
      reason: "already-filled",
      detail: `Row ${row.id} already holds video ${row.videoId} — never overwrite.`,
    };
  }
  if (!(ATTACHABLE_ROW_STATUSES as readonly string[]).includes(row.status)) {
    return {
      kind: "hold",
      reason: "not-attachable",
      detail: `Row ${row.id} is ${row.status} — not in an attachable state.`,
    };
  }
  // Phase guard (defense-in-depth over `status` + `videoId`): the row must be
  // in a phase a VIDEOLESS awaiting row can legitimately hold (see
  // ATTACHABLE_PHASE_STATES — including FEEDBACK/DONE, the Inc 6b
  // submit-before-poll state). "Already delivered" was handled ABOVE by the
  // videoId check; this only rejects creator-side / terminal / impossible
  // phases (FILMING, POSTED, ERROR, EDITING/DONE, …) — e.g. a row manually
  // dragged out of the editing pipeline in the planner.
  if (!isAttachablePhaseState(row.creativePhase, row.editorState)) {
    return {
      kind: "hold",
      reason: "wrong-phase",
      detail: `Row ${row.id} is ${row.creativePhase}/${row.editorState} — not a phase a videoless script row awaiting a cut can hold.`,
    };
  }
  return { kind: "match", row };
}

// ─── Attach compare-and-set arg shapes (executed in lib/drive/ready-attach) ──

/**
 * The FINISH accounting merged into an attach that COMPLETES an in-progress edit
 * (pre-state EDITING/*, NOT_STARTED/*). When ABSENT (pre-state already
 * FEEDBACK/DONE — pool submit won the race), the attach is attach-ONLY: it
 * preserves the existing editDoneAt/editNetMs/editBreakCount instead of
 * overwriting them (F3). Computed by the caller under the post lock from the
 * closed + open breaks.
 */
export interface AttachAccounting {
  /** Absolute accumulated net-ms after this finish (priorNet + this session). */
  readonly editNetMs: number;
  /** Absolute accumulated closed-break count after this finish. */
  readonly editBreakCount: number;
}

export interface AttachCasInput {
  readonly postId: string;
  readonly videoId: string;
  readonly now: Date;
  /** Pre-resolved via resolveFillHashtags(row.hashtags, campaign defaults). */
  readonly hashtags: string | null;
  /** Pre-resolved via resolveDriveIngestCaption — never blank. */
  readonly description: string;
  /**
   * FINISH accounting to merge (pre-state was mid-edit) → stamps editDoneAt=now
   * plus the accumulated net/break totals. `null` when the row is ALREADY
   * FEEDBACK/DONE (submit-before-poll): attach only, preserving the existing
   * editDoneAt/editNetMs/editBreakCount byte-for-byte (F3).
   */
  readonly accounting: AttachAccounting | null;
}

export interface AttachCasArgs {
  readonly where: {
    readonly id: string;
    /** Never overwrite / double-attach: only a still-videoless row is ours. */
    readonly videoId: null;
    readonly status: { readonly in: AttachableRowStatus[] };
    /**
     * The WHOLE attachable-phase whitelist as an OR — NOT the exact phase the
     * matcher observed. A legitimate transition between the candidate read and
     * this CAS (pool accept NOT_STARTED→EDITING/IN_PROGRESS, pool submit
     * EDITING→FEEDBACK/DONE) keeps the row inside the whitelist, so the attach
     * still lands atomically instead of false-holding a benign race (which
     * would strand the delivery — the dedupe marker blocks retries). count 0
     * then only remains for GENUINE conflicts: videoId got set, status left
     * the attachable set, the row left the whitelist (e.g. planner drag to
     * FILMING/POSTED), or the row is gone → attach-conflict hold is correct.
     */
    readonly OR: Array<{
      readonly creativePhase: AttachableCreativePhase;
      readonly editorState: string;
    }>;
  };
  readonly data: {
    readonly videoId: string;
    /** ALWAYS held for the VA — never SCHEDULED, never a publish job (B9). */
    readonly status: "PENDING_APPROVAL";
    readonly creativePhase: "FEEDBACK";
    readonly editorState: "DONE";
    /** Stamped ONLY on the accounting path; omitted (preserved) on attach-only. */
    readonly editDoneAt?: Date;
    readonly filledFromDriveAt: Date;
    readonly hashtags: string | null;
    readonly description: string;
    /** Accumulated net-ms — merged ONLY on the accounting path. */
    readonly editNetMs?: number;
    /** Accumulated break count — merged ONLY on the accounting path. */
    readonly editBreakCount?: number;
  };
}

/**
 * updateMany args for the atomic attach claim: exactly the state the VA
 * approval queue (lib/va/approval-queue.ts) and Inc-3 dispatch expect. ONE
 * guarded updateMany — never read-then-write. Caption comes from the same
 * Drive ingest helper as the normal path (custom overwrites; filename mode
 * keeps a non-blank script caption). count !== 1 → the row
 * genuinely changed underneath us (videoId set / status flipped / phase left
 * the whitelist) → the whole attach aborts and the file HOLDS. `isLate` is
 * intentionally untouched (a late row filling late is designed behavior).
 *
 * F3: editDoneAt/editNetMs/editBreakCount are merged ONLY when `accounting` is
 * present (the attach is the finishing act). When null (the row is already
 * FEEDBACK/DONE from pool submit), those columns are OMITTED so the earlier
 * finish's values are preserved rather than overwritten with attach time.
 */
export function attachCasArgs(input: AttachCasInput): AttachCasArgs {
  return {
    where: {
      id: input.postId,
      videoId: null,
      status: { in: [...ATTACHABLE_ROW_STATUSES] },
      OR: ATTACHABLE_PHASE_STATES.map((s) => ({ ...s })),
    },
    data: {
      videoId: input.videoId,
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      filledFromDriveAt: input.now,
      hashtags: input.hashtags,
      description: input.description,
      ...(input.accounting
        ? {
            editDoneAt: input.now,
            editNetMs: input.accounting.editNetMs,
            editBreakCount: input.accounting.editBreakCount,
          }
        : {}),
    },
  };
}

export interface EditTaskSubmitArgs {
  readonly where: {
    readonly scheduledPostId: string;
    readonly status: { readonly in: Array<"AVAILABLE" | "CLAIMED"> };
  };
  readonly data: {
    readonly status: "SUBMITTED";
    readonly submittedAt: Date;
  };
}

/**
 * Idempotent EditTask flip inside the attach transaction: the import IS the
 * proof the cut was delivered, so a forgot-to-click-submit editor's CLAIMED
 * task (or a never-claimed AVAILABLE one) flips to SUBMITTED. count 0 is a
 * NO-OP, never an error — in the SUBMIT-BEFORE-POLL order (editor clicked Done
 * first, Inc 6b already flipped the task SUBMITTED and drove the row to
 * FEEDBACK/DONE) the attach still proceeds and this guarded update simply
 * matches nothing, preserving the original submittedAt. DONE is never touched.
 * String literals (not lib/editor/pool constants) keep this module
 * prisma-import-free; the values are pinned by tests on both sides.
 */
export function editTaskSubmitArgs(
  scheduledPostId: string,
  now: Date,
): EditTaskSubmitArgs {
  return {
    where: { scheduledPostId, status: { in: ["AVAILABLE", "CLAIMED"] } },
    data: { status: "SUBMITTED", submittedAt: now },
  };
}

// ─── Shared P2002 detection (dedupe unique on Video) ─────────────────────────

/**
 * True ONLY for the additive `@@unique([userId, driveFileId])` dedupe violation
 * — the one P2002 that means "this Drive file was already imported by this
 * user" and is therefore a safe already-imported no-op (skip + free the
 * duplicate upload). Two overlapping poll ticks importing the same file race on
 * this and the loser lands here.
 *
 * CRITICAL: `Video.storagePath` is ALSO `@unique`, so a bare `code === "P2002"`
 * check would MISCLASSIFY a storagePath collision as already-imported. The
 * caller then deletes the just-uploaded storage object — and for a storagePath
 * clash that object can belong to an EXISTING Video (silent data loss). Any
 * other P2002 (or a P2002 whose target we can't confirm) must therefore
 * propagate as a real error and must NOT trigger the delete.
 *
 * Prisma reports the violated constraint in `meta.target`, whose shape varies by
 * connector/version — either the column-name array (`["userId","driveFileId"]`)
 * or the index-name string (`"Video_userId_driveFileId_key"`). Both are matched
 * defensively; an absent/unknown target fails closed (returns false).
 */
export function isDriveFileDedupeViolation(err: unknown): boolean {
  if (
    typeof err !== "object" ||
    err === null ||
    (err as { code?: unknown }).code !== "P2002"
  ) {
    return false;
  }
  const target = (err as { meta?: { target?: unknown } }).meta?.target;
  if (Array.isArray(target)) {
    // Column-array shape: exactly the (userId, driveFileId) composite, any order.
    return (
      target.length === 2 &&
      target.includes("userId") &&
      target.includes("driveFileId")
    );
  }
  if (typeof target === "string") {
    // Index-name shape, e.g. "Video_userId_driveFileId_key": both halves present.
    return target.includes("userId") && target.includes("driveFileId");
  }
  // Unknown / absent target — cannot confirm the dedupe unique → fail closed.
  return false;
}
