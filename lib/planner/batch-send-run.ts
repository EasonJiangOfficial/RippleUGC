/**
 * lib/planner/batch-send-run.ts — SEND N VIDEOS TO THE EDITOR, THE CLIENT RUN.
 *
 * Owner, 2026-08-20: *"on the editing page sending a new video should have 2
 * options, single video, or batch … also batch video sendign to editor should
 * work too with clip to video matching"*.
 *
 * The clip-to-video matching is `lib/planner/material-groups.ts` and the
 * whole-batch refusal is `lib/planner/batch-handoff.ts`; both already shipped
 * for the Plan path (#1400, #1403). What was missing is a way to RUN that board
 * anywhere other than inside `NewVideoComposer`, whose own batch loop is welded
 * to the composer's schedule, campaign and account state. The editing page and
 * the planner slide-out have none of those: a send from there is raw clips and
 * an editor, nothing else.
 *
 * So the orchestration is a plain async function with INJECTED dependencies,
 * the same reason `batch-plan-run.ts` gives next door: at N=10 a PARTIAL
 * failure is the normal case, every partial-failure branch is a rule, and a
 * rule reachable only through six clicks in jsdom is a rule nobody tests.
 *
 * ⚠️ NO CREDIT CONCEPT ANYWHERE. V2's version of this loop priced the batch in
 * credits (`requiredCredits`, `balanceCredits`, `batchEditCostNote`). Main has
 * no credit system; the gate is `resolveSendClipsAccess().allowed` plus the
 * ceilings in `batch-handoff.ts`, evaluated by the caller BEFORE this function
 * is reached.
 *
 * ⚠️ SEQUENTIAL, NOT `Promise.all`. Ten concurrent multi-hundred-MB uploads
 * fight the shared uploader's own part budget (lib/upload/part-budget.ts), and
 * "video 3 of 10" is only a true sentence when it is.
 *
 * ═══ THE ORDER PER VIDEO, AND WHY EACH STEP CAN FAIL ALONE ════════════════
 *   1. MINT THE ROW   `POST /api/posts/draft`. Costs no quota — a draft with
 *                     no `videoId` is not counted by `countPostsCreatedToday`.
 *   2. UPLOAD ITS CLIPS  one at a time, STOPPING at the first failure: the
 *                     usual cause (a cap refusal, a dead connection) applies to
 *                     every file behind it, and a video missing a clip is
 *                     incomplete however many of the rest landed. Same `break`
 *                     as `ClipsHandoffPanel` and the composer's batch loop.
 *   3. HAND IT OVER   `PATCH /api/posts/[id] { footageAction: "HAND_OFF" }`.
 *
 * ⛳ A ROW THAT LANDED IS NEVER REPORTED AS `failed`, even when step 2 or 3
 * did not. Re-running it would mint a SECOND post for the same clips. It comes
 * back `created` with `handoffFailure`, which `retryableHandoffRefs` refuses to
 * retry and `BatchResults` prints on that row. This is the same contract the
 * composer's loop keeps, and the reason it is written down twice is that both
 * of them read `lib/planner/batch-handoff.ts`'s outcome model, not each other.
 */
import type {
  BatchHandoffFailureCode,
  BatchHandoffOutcome,
} from "@/lib/planner/batch-handoff";
import type { MaterialVideo, StagedMaterial } from "@/lib/planner/material-groups";

/** One file staged in the browser, still carrying the `File` to upload. */
export interface SendableMaterial extends StagedMaterial {
  readonly file: File;
}

export interface BatchSendDeps {
  /** `POST /api/posts/draft` → the new row's id. */
  readonly createDraft: () => Promise<string>;
  /** `POST /api/posts/[id]/edit-assets` for one file. */
  readonly uploadAsset: (postId: string, file: File) => Promise<unknown>;
  /**
   * `PATCH /api/posts/[id] { footageAction: "HAND_OFF" }`.
   *
   * Resolves with the server's own refusal sentence when it said no, and
   * `null` when the hand-off landed. The server's words are carried through
   * rather than replaced: they are the only thing on screen that says what to
   * change.
   */
  /**
   * ⛳ `ref` IS THE BOARD ROW, and it is here because the reference video is
   * PER VIDEO (owner, 2026-08-28: *"Each single video should have a reference
   * video"*). The pool rail attaches that video's own reference before it
   * hands off, and `postId` alone cannot say which board card minted the row.
   */
  readonly handOff: (
    postId: string,
    editorUserId: string | null,
    ref: string,
    /** This video's own hand-off note, trimmed; omitted when blank. */
    note?: string,
  ) => Promise<string | null>;
}

export interface BatchSendProgress {
  readonly ref: string;
  readonly phase: "row" | "upload" | "handoff";
  /** `1` of `total` files, while `phase === "upload"`. */
  readonly file?: number;
  readonly totalFiles?: number;
}

export interface BatchSendArgs {
  /** The board, from `lib/planner/material-groups.ts`. */
  readonly videos: readonly MaterialVideo[];
  /** The tray. A video names its files by `storagePath`; this holds them. */
  readonly material: readonly SendableMaterial[];
  /** The editor the creator picked, or `null` to let the server default. */
  readonly editorUserId: string | null;
  readonly deps: BatchSendDeps;
  /** Optional per-video hand-off note, keyed by video id. Sent as `handOffNotes`. */
  readonly notes?: Readonly<Record<string, string>>;
  /** Re-run only these video ids. Omit for the whole board. */
  readonly only?: readonly string[];
  readonly onProgress?: (p: BatchSendProgress) => void;
  readonly onOutcome?: (o: BatchHandoffOutcome) => void;
}

/**
 * A network throw AFTER the request went out may well have committed, so it is
 * `UNKNOWN_COMMIT` (never retryable — see its docblock) rather than
 * `ROW_FAILED`, which asserts that no row exists.
 */
function draftFailure(ref: string, err: unknown): BatchHandoffOutcome {
  const refused = err instanceof Error && err.message.trim().length > 0;
  const code: BatchHandoffFailureCode = refused ? "ROW_FAILED" : "UNKNOWN_COMMIT";
  return {
    ref,
    status: "failed",
    phase: "post",
    code,
    message: refused
      ? (err as Error).message
      : "Ripple could not tell whether this one was created. Check your planner before sending it again.",
  };
}

export async function runBatchSendToEditor(
  args: BatchSendArgs,
): Promise<readonly BatchHandoffOutcome[]> {
  const { videos, material, editorUserId, deps, notes, only, onProgress, onOutcome } =
    args;
  const byPath = new Map(material.map((m) => [m.storagePath, m]));
  const board = only ? videos.filter((v) => only.includes(v.id)) : videos;
  const outcomes: BatchHandoffOutcome[] = [];

  const record = (o: BatchHandoffOutcome) => {
    outcomes.push(o);
    onOutcome?.(o);
  };

  for (const video of board) {
    const ref = video.id;
    onProgress?.({ ref, phase: "row" });

    let postId: string;
    try {
      postId = await deps.createDraft();
    } catch (err) {
      record(draftFailure(ref, err));
      continue;
    }

    // ── The row exists from here down, so nothing below may report `failed`.
    const files = video.materialPaths
      .map((p) => byPath.get(p))
      .filter((m): m is SendableMaterial => Boolean(m));

    let uploadFailure: string | null = null;
    for (const [index, staged] of files.entries()) {
      onProgress?.({
        ref,
        phase: "upload",
        file: index + 1,
        totalFiles: files.length,
      });
      try {
        await deps.uploadAsset(postId, staged.file);
      } catch (err) {
        uploadFailure =
          err instanceof Error && err.message.trim()
            ? err.message
            : `${staged.filename} did not upload, so this one was not sent. Open it in your planner to add it.`;
        break;
      }
    }

    if (uploadFailure) {
      record({ ref, status: "created", postId, handoffFailure: uploadFailure });
      continue;
    }

    // ⛳ NO CLIPS, NO HAND-OFF. `PATCH { footageAction: "HAND_OFF" }` refuses an
    // empty row with a 409 ("Upload your clips before sending them to your
    // editor.") — correctly. Asking anyway turns every empty video on the board
    // into a red line about a row that was created exactly as asked.
    if (files.length === 0) {
      record({ ref, status: "created", postId, handoffSkipped: true });
      continue;
    }

    onProgress?.({ ref, phase: "handoff" });
    try {
      const note = notes?.[ref]?.trim();
      const refusal = note
        ? await deps.handOff(postId, editorUserId, ref, note)
        : await deps.handOff(postId, editorUserId, ref);
      record(
        refusal
          ? { ref, status: "created", postId, handoffFailure: refusal }
          : { ref, status: "created", postId },
      );
    } catch {
      record({
        ref,
        status: "created",
        postId,
        handoffFailure:
          "This one was created but it did not reach your editor. Send it from the video.",
      });
    }
  }

  return outcomes;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE REAL DEPENDENCIES
// ═══════════════════════════════════════════════════════════════════════════

async function readError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" && body.error.trim()
    ? body.error
    : fallback;
}

/**
 * The browser's real implementations. Split out so the panel mounts one object
 * and every test above swaps it whole.
 *
 * `uploadAsset` is passed in rather than imported here: `uploadEditAssetFile`
 * drags the whole multipart uploader into any module that touches this one.
 */
export function browserBatchSendDeps(
  uploadAsset: BatchSendDeps["uploadAsset"],
): BatchSendDeps {
  return {
    uploadAsset,
    createDraft: async () => {
      const res = await fetch("/api/posts/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) {
        throw new Error(
          await readError(res, "Ripple could not start a post for this one."),
        );
      }
      const body = (await res.json()) as { id?: string };
      if (!body.id) throw new Error("Ripple could not start a post for this one.");
      return body.id;
    },
    handOff: async (postId, editorUserId, _ref, note) => {
      const res = await fetch(`/api/posts/${encodeURIComponent(postId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          footageAction: "HAND_OFF",
          // The editor the creator picked, not the server's default. The server
          // re-checks it against the EditorAssignment row and notifies ONLY
          // them. Omitted when there is nothing to name.
          ...(editorUserId ? { handOffEditorUserId: editorUserId } : {}),
          ...(note ? { handOffNotes: note } : {}),
        }),
      });
      if (res.ok) return null;
      return readError(
        res,
        "This one was created but it did not reach your editor. Send it from the video.",
      );
    },
  };
}
