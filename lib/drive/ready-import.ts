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
  readonly hashtags: string | null;
}

export type ReadyHoldReason =
  | "no-code" // filename does not start with a parsable RUGC code
  | "no-candidate" // no script row of this creator matches the code
  | "ambiguous" // >1 rows share the 6-char id prefix — never guess
  | "campaign-mismatch" // the row belongs to a DIFFERENT campaign than this folder
  | "already-filled" // the row already holds a video — never overwrite
  | "not-attachable" // the row is in a terminal / non-claimable status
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
  return { kind: "match", row };
}

// ─── Attach compare-and-set arg shapes (executed in lib/drive/ready-attach) ──

export interface AttachCasInput {
  readonly postId: string;
  readonly videoId: string;
  readonly now: Date;
  /** Pre-resolved via resolveFillHashtags(row.hashtags, campaign defaults). */
  readonly hashtags: string | null;
}

export interface AttachCasArgs {
  readonly where: {
    readonly id: string;
    /** Never overwrite / double-attach: only a still-videoless row is ours. */
    readonly videoId: null;
    readonly status: { readonly in: AttachableRowStatus[] };
  };
  readonly data: {
    readonly videoId: string;
    /** ALWAYS held for the VA — never SCHEDULED, never a publish job (B9). */
    readonly status: "PENDING_APPROVAL";
    readonly creativePhase: "FEEDBACK";
    readonly editorState: "DONE";
    readonly editDoneAt: Date;
    readonly filledFromDriveAt: Date;
    readonly hashtags: string | null;
  };
}

/**
 * updateMany args for the atomic attach claim: exactly the state the VA
 * approval queue (lib/va/approval-queue.ts) and Inc-3 dispatch expect. The
 * row's own caption is deliberately NOT touched (an Ultra caption is the
 * reference caption stamped at script-drop; a filename is never a caption).
 * count !== 1 → the row changed underneath us → the whole attach aborts and
 * the file HOLDS. `isLate` is intentionally untouched (a late row filling
 * late is designed behavior).
 */
export function attachCasArgs(input: AttachCasInput): AttachCasArgs {
  return {
    where: {
      id: input.postId,
      videoId: null,
      status: { in: [...ATTACHABLE_ROW_STATUSES] },
    },
    data: {
      videoId: input.videoId,
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      editDoneAt: input.now,
      filledFromDriveAt: input.now,
      hashtags: input.hashtags,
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
 * task (or a never-claimed AVAILABLE one) flips to SUBMITTED. count 0 is fine
 * — the editor already submitted via pool-submit (whose FEEDBACK
 * normalization makes the reverse order safe too). DONE is never touched.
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
 * True for a Prisma unique-constraint violation (P2002). With the additive
 * `@@unique([userId, driveFileId])` on Video, two overlapping poll ticks that
 * both try to import the same Drive file race safely: the loser's create
 * throws P2002 → "already imported" no-op (clean up the duplicate upload,
 * skip the file).
 */
export function isUniqueConstraintViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "P2002"
  );
}
