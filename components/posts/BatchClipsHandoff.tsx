"use client";

/**
 * BatchClipsHandoff — "several videos at once".
 *
 * Owner's ask, in one sentence: a creator with forty clips on their phone
 * should be able to say *these four are one video, those three are another*
 * and hand the whole lot over in one go. Nothing else in the product groups
 * material, and N single sends cannot express it at all.
 *
 * ── THE ONE DESIGN DECISION ──────────────────────────────────────────────
 * ORGANISE FIRST, UPLOAD SECOND.
 *
 * The V2 branch uploaded every file to a user-scoped staging namespace before
 * the organiser ran, because its organiser grouped by STORAGE KEY and a key
 * only exists once the object does. Main's uploader presigns against a POST id
 * (`/api/posts/[id]/edit-assets`), so copying that shape would have meant a new
 * staging namespace, a new upload-url route, a server-side object copy, and a
 * discard path for abandoned batches.
 *
 * Instead the organiser groups client-side `File` objects (identity is a
 * client-minted id, never a storage key), and the RUN mints one draft per group
 * and uploads that group's files straight onto its own post. An abandoned batch
 * therefore uploads zero bytes. The cost is that the creator waits at submit
 * rather than at staging, which is the right trade: the wait is the same
 * bytes either way, and only the finished batches pay it.
 *
 * ── NO NEW API SURFACE ───────────────────────────────────────────────────
 * The run is a sequential client loop over three endpoints that already exist
 * and are already authorised:
 *
 *     POST  /api/posts/draft                     -> { id }
 *     uploadEditAssetFile(id, file)  x N         (existing, progress + cancel)
 *     PATCH /api/posts/{id} { footageAction: "HAND_OFF", handOffEditorUserId }
 *
 * The server re-checks `resolveSendClipsAccess` and `isEditorAssignedToCreator`
 * on every one of those PATCHes, so the batch adds no authorisation surface.
 * That is the point.
 *
 * ⚠️ SEQUENTIAL, NEVER `Promise.all`. Twenty concurrent 500 MB uploads fight
 * the same shared part budget, and serial execution is what makes "video 3 of
 * 8" a true statement rather than a guess.
 *
 * ── STYLE CONSTRAINTS THAT ARE NOT NEGOTIABLE HERE ───────────────────────
 *   · The retired spinner idiom is banned repo-wide: progress is a real bar
 *     and the busy state is `RippleLoader`.
 *   · Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently. Every
 *     translucent fill below is `color-mix(in srgb, var(--x) NN%, transparent)`.
 *   · No em dashes in anything a creator reads.
 */
import {
  useCallback,
  useId,
  useMemo,
  useState,
  type DragEvent,
} from "react";
import { FileAudio, Film, Image as ImageIcon, Plus, Trash2, UploadCloud } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import {
  EDIT_ASSET_ACCEPT_ATTRIBUTE,
  MAX_EDIT_ASSETS_PER_POST,
  MAX_EDIT_ASSET_TOTAL_BYTES,
  editAssetKindFromMime,
  formatBytes,
  type EditAssetKind,
} from "@/lib/editing/edit-assets";
import { isUploadCancelled, uploadEditAssetFile } from "@/lib/upload/edit-asset-upload";

/* ────────────────────────────────────────────────────────────────────────────
 * THE GROUPING RULES AND THE RUN.
 *
 * ponytail: these live here rather than in `lib/editing/batch-groups.ts` +
 * `lib/editing/batch-send.ts` because those two modules are owned by another
 * agent working in parallel and do not exist on this branch. The names and
 * signatures below are the agreed contract verbatim, so the upgrade is to
 * delete this block and add two imports. Do that as soon as both land, so
 * there is one implementation of "a file belongs to exactly one group".
 * ──────────────────────────────────────────────────────────────────────────*/

/** Files still in the tray. `id` is client-minted; a storage key never exists yet. */
export interface StagedFile {
  readonly id: string;
  readonly file: File;
  readonly kind: EditAssetKind;
  readonly sizeBytes: number;
}

/** One future video. `id` is client-local and is also the outcome `ref`. */
export interface ClipGroup {
  readonly id: string;
  readonly fileIds: readonly string[];
}

export type BatchFailureCode =
  | "DRAFT_FAILED"
  | "UPLOAD_FAILED"
  | "HANDOFF_FAILED"
  | "DAY_CAP_REACHED";

export interface BatchOutcome {
  readonly ref: string;
  readonly ok: boolean;
  readonly code?: BatchFailureCode;
  readonly message?: string;
  /**
   * Set as soon as the draft exists, even when a later step failed. A retry
   * reuses it rather than minting a second empty planner row for one video.
   */
  readonly postId?: string;
  /**
   * The files already stored on `postId`. A retry skips these, so a group that
   * died on file 7 of 8 does not re-send the six 400 MB files that landed, and
   * cannot double-attach them.
   */
  readonly uploadedFileIds?: readonly string[];
}

/** Ten groups is the ceiling a single hand-off session stays legible at. */
export const MAX_CLIP_GROUPS = 10;
/** The tray. Fifty files is V2's `MAX_BATCH_ITEMS`, inherited, not invented. */
export const MAX_STAGED_FILES = 50;

/** The pile's drop-target id. `dataTransfer` only carries strings. */
const UNASSIGNED = "__unassigned__";

let idSeq = 0;
function mintId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${idSeq}`;
}

function groupBytes(group: ClipGroup, staged: readonly StagedFile[]): number {
  return group.fileIds.reduce(
    (sum, id) => sum + (staged.find((s) => s.id === id)?.sizeBytes ?? 0),
    0,
  );
}

function groupIsFull(group: ClipGroup): boolean {
  return group.fileIds.length >= MAX_EDIT_ASSETS_PER_POST;
}

/**
 * Move one file into `targetId`, or back to the pile with `null`.
 *
 * THE RULE IS REMOVE-BEFORE-ADD, in ONE map: the id is stripped from every
 * group and appended to the target in the same operation, so a file can never
 * exist in two groups no matter what a stale drag handler asks for.
 *
 * The three guards are NO-OPS, never partial moves. A rejected drop must leave
 * the file exactly where it was rather than dropping it out of its group.
 */
export function assignFile(
  groups: readonly ClipGroup[],
  fileId: string,
  targetId: string | null,
): ClipGroup[] {
  if (targetId !== null) {
    const target = groups.find((g) => g.id === targetId);
    if (!target) return groups as ClipGroup[]; // stale handler, unknown group
    if (target.fileIds.includes(fileId)) return groups as ClipGroup[];
    if (groupIsFull(target)) return groups as ClipGroup[];
  }
  return groups.map((g) => {
    const without = g.fileIds.filter((id) => id !== fileId);
    return g.id === targetId ? { ...g, fileIds: [...without, fileId] } : { ...g, fileIds: without };
  });
}

/** Derived, NEVER stored: the tray in its own order, minus everything filed. */
export function unassignedIds(
  staged: readonly StagedFile[],
  groups: readonly ClipGroup[],
): string[] {
  const filed = new Set(groups.flatMap((g) => g.fileIds));
  return staged.filter((s) => !filed.has(s.id)).map((s) => s.id);
}

/**
 * Append one empty group.
 *
 * The id comes from the HIGHEST `video-N` ever issued, not `length`: after a
 * delete, `length` re-issues an id that a mid-flight drag still points at, and
 * the drop then lands in the wrong video.
 */
export function newClipGroup(existing: readonly ClipGroup[]): ClipGroup[] {
  const highest = existing.reduce((max, g) => {
    const n = Number.parseInt(g.id.replace("video-", ""), 10);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return [...existing, { id: `video-${highest + 1}`, fileIds: [] }];
}

/** Delete a group. Its files return to the pile; nothing is discarded. */
export function removeClipGroup(
  groups: readonly ClipGroup[],
  id: string,
): ClipGroup[] {
  return groups.filter((g) => g.id !== id);
}

/**
 * How many groups today's remaining post quota can carry.
 *
 * Allocated IN ORDER and decided BEFORE the first draft is minted, so the
 * creator is told "you can send 5 of 12 today" up front rather than finding
 * out at group 6. `remaining === null` means unlimited: `PLAN_LIMITS.ADMIN`
 * is `Infinity`, which `JSON.stringify` emits as `null`.
 */
export function planDayCap(groupCount: number, remaining: number | null): number {
  if (remaining === null) return groupCount;
  return Math.max(0, Math.min(groupCount, remaining));
}

/** Refs worth sending again. A day cap will re-refuse, so it is excluded. */
export function retryableRefs(outcomes: readonly BatchOutcome[]): string[] {
  return outcomes.filter((o) => !o.ok && o.code !== "DAY_CAP_REACHED").map((o) => o.ref);
}

export function batchSummaryLine(outcomes: readonly BatchOutcome[]): string {
  const sent = outcomes.filter((o) => o.ok).length;
  const failed = outcomes.length - sent;
  if (failed === 0) {
    return sent === 1 ? "1 video sent to your editor." : `${sent} videos sent to your editor.`;
  }
  if (sent === 0) {
    return failed === 1 ? "That video was not sent." : `None of the ${failed} videos were sent.`;
  }
  return `${sent} sent, ${failed} not sent.`;
}

/* ──────────────────────────────────────────────────────────────────────────*/

interface Progress {
  readonly groupIndex: number;
  readonly groupTotal: number;
  readonly filePct: number;
  readonly filename: string;
}

/** A translucent fill that actually compiles on Tailwind 3.4.19. */
function tint(token: string, percent: number): string {
  return `color-mix(in srgb, var(${token}) ${percent}%, transparent)`;
}

const KIND_ICON: Record<EditAssetKind, typeof Film> = {
  VIDEO: Film,
  IMAGE: ImageIcon,
  AUDIO: FileAudio,
};

async function readRemainingPosts(): Promise<number | null> {
  try {
    const res = await fetch("/api/user/plan");
    if (!res.ok) return null;
    const data = (await res.json()) as { posts?: { today?: unknown; limit?: unknown } };
    const limit = data.posts?.limit;
    const today = data.posts?.today;
    // `Infinity` serialises to null, and null means unlimited.
    if (typeof limit !== "number" || !Number.isFinite(limit)) return null;
    return Math.max(0, limit - (typeof today === "number" ? today : 0));
  } catch {
    // The SERVER is the authority (`canCreatePost` runs on every attach). A
    // failed courtesy read must not refuse a batch the server would allow.
    return null;
  }
}

export interface BatchClipsHandoffProps {
  /** Passed straight to `POST /api/posts/draft` so the rows land in the right campaign. */
  readonly campaignId?: string | null;
  /** The post's org, so the access answer matches the one the server enforces. */
  readonly brandId?: string | null;
  /** Fired once at least one group reached an editor, so the host can refresh. */
  readonly onSent?: () => void;
}

export function BatchClipsHandoff({
  campaignId,
  brandId,
  onSent,
}: BatchClipsHandoffProps) {
  const access = useSendClipsAccess(brandId);
  const inputId = useId();

  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [groups, setGroups] = useState<ClipGroup[]>([]);
  const [screen, setScreen] = useState<"stage" | "organise" | "results">("stage");
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [outcomes, setOutcomes] = useState<BatchOutcome[]>([]);

  const selectedEditorId =
    picked && access.editors.some((e) => e.userId === picked)
      ? picked
      : access.defaultEditorUserId;

  const byId = useMemo(() => {
    const map = new Map<string, StagedFile>();
    for (const s of staged) map.set(s.id, s);
    return map;
  }, [staged]);

  const pile = useMemo(() => unassignedIds(staged, groups), [staged, groups]);

  const addFiles = useCallback((files: readonly File[]) => {
    if (files.length === 0) return;
    setError(null);
    const rejected = files.filter((f) => editAssetKindFromMime(f.type) === null);
    const accepted = files.filter((f) => editAssetKindFromMime(f.type) !== null);
    if (rejected.length > 0) {
      setError(
        rejected.length === 1
          ? `${rejected[0].name} is not a type your editor can use. Add videos, photos, or sound files.`
          : `${rejected.length} files were not a type your editor can use. Add videos, photos, or sound files.`,
      );
    }
    setStaged((prev) => {
      const room = MAX_STAGED_FILES - prev.length;
      if (room <= 0) {
        setError(`You can stage up to ${MAX_STAGED_FILES} files at once.`);
        return prev;
      }
      if (accepted.length > room) {
        setError(
          `Only the first ${room} files were added. You can stage up to ${MAX_STAGED_FILES} at once.`,
        );
      }
      return [
        ...prev,
        ...accepted.slice(0, room).map((file) => ({
          id: mintId("file"),
          file,
          kind: editAssetKindFromMime(file.type) ?? ("VIDEO" as EditAssetKind),
          sizeBytes: file.size,
        })),
      ];
    });
  }, []);

  const move = useCallback((fileId: string, targetId: string | null) => {
    setGroups((prev) => assignFile(prev, fileId, targetId));
  }, []);

  const onDropInto = useCallback(
    (targetId: string | null) => (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      const fileId = e.dataTransfer.getData("text/plain");
      if (fileId) move(fileId, targetId);
    },
    [move],
  );

  /**
   * The run. One group at a time, three calls each, and a failure is THAT
   * group's outcome rather than the end of the batch: a 403 on group 3 must
   * not strand groups 4 through 8 that would have succeeded.
   */
  const send = useCallback(
    async (only?: readonly string[], carry?: readonly BatchOutcome[]) => {
      const targets = only
        ? groups.filter((g) => only.includes(g.id))
        : groups.filter((g) => g.fileIds.length > 0);
      if (targets.length === 0) return;

      setRunning(true);
      setError(null);

      const allowed = planDayCap(targets.length, await readRemainingPosts());
      const results: BatchOutcome[] = [];

      for (let i = 0; i < targets.length; i++) {
        const group = targets[i];
        const previous = carry?.find((o) => o.ref === group.id);

        if (i >= allowed) {
          results.push({
            ref: group.id,
            ok: false,
            code: "DAY_CAP_REACHED",
            message: "You have reached today's post limit. Send this one tomorrow.",
          });
          continue;
        }

        setProgress({
          groupIndex: i + 1,
          groupTotal: targets.length,
          filePct: 0,
          filename: "",
        });

        // 1. The row. Reused from a previous attempt when there is one, so a
        //    retry cannot mint a second empty planner row for the same video.
        let postId = previous?.postId ?? null;
        if (!postId) {
          try {
            const res = await fetch("/api/posts/draft", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(campaignId ? { campaignId } : {}),
            });
            const body = (await res.json().catch(() => ({}))) as {
              id?: string;
              error?: string;
            };
            if (!res.ok || !body.id) {
              results.push({
                ref: group.id,
                ok: false,
                code: "DRAFT_FAILED",
                message: body.error ?? "Could not start a post for this video.",
              });
              continue;
            }
            postId = body.id;
          } catch {
            results.push({
              ref: group.id,
              ok: false,
              code: "DRAFT_FAILED",
              message: "Network error while starting this video.",
            });
            continue;
          }
        }

        // 2. This group's files, and ONLY this group's. Serial on purpose, and
        //    skipping whatever a previous attempt already stored.
        let uploadFailure: string | null = null;
        const done = new Set(previous?.uploadedFileIds ?? []);
        for (const fileId of group.fileIds) {
          if (done.has(fileId)) continue;
          const item = byId.get(fileId);
          if (!item) continue;
          try {
            await uploadEditAssetFile(postId, item.file, {
              onProgress: (pct) =>
                setProgress({
                  groupIndex: i + 1,
                  groupTotal: targets.length,
                  filePct: pct,
                  filename: item.file.name,
                }),
            });
            done.add(fileId);
          } catch (e) {
            uploadFailure = isUploadCancelled(e)
              ? "That upload was cancelled."
              : e instanceof Error
                ? e.message
                : "A file could not be added.";
            break;
          }
        }
        if (uploadFailure) {
          results.push({
            ref: group.id,
            ok: false,
            code: "UPLOAD_FAILED",
            message: uploadFailure,
            postId,
            uploadedFileIds: [...done],
          });
          continue;
        }

        // 3. The hand-off. The server re-checks the editor against the
        //    EditorAssignment row, so a picked id is a request, not a grant.
        try {
          const res = await fetch(`/api/posts/${postId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              footageAction: "HAND_OFF",
              ...(selectedEditorId ? { handOffEditorUserId: selectedEditorId } : {}),
            }),
          });
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          if (!res.ok) {
            results.push({
              ref: group.id,
              ok: false,
              code: "HANDOFF_FAILED",
              message: body.error ?? "Could not send this video to your editor.",
              postId,
              uploadedFileIds: [...done],
            });
            continue;
          }
          results.push({ ref: group.id, ok: true, postId, uploadedFileIds: [...done] });
        } catch {
          results.push({
            ref: group.id,
            ok: false,
            code: "HANDOFF_FAILED",
            message: "Network error while sending this video.",
            postId,
            uploadedFileIds: [...done],
          });
        }
      }

      // Refs that were not in this pass keep their earlier outcome, matched by
      // `ref` and never by index: a retry sends a different subset.
      const merged = only
        ? [
            ...(carry ?? []).filter((o) => !results.some((r) => r.ref === o.ref)),
            ...results,
          ]
        : results;

      setOutcomes(merged);
      setProgress(null);
      setRunning(false);
      setScreen("results");
      if (results.some((r) => r.ok)) onSent?.();
    },
    [byId, campaignId, groups, onSent, selectedEditorId],
  );

  const nonEmpty = groups.filter((g) => g.fileIds.length > 0);
  const blocked =
    groups.length === 0
      ? "Make at least one video before you send."
      : nonEmpty.length !== groups.length
        ? "Every video needs at least one file, or delete the empty one."
        : null;

  // ── Screen 1: stage ──────────────────────────────────────────────────────
  if (screen === "stage") {
    return (
      <div className="flex flex-col gap-3" data-testid="batch-clips-handoff">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            addFiles(Array.from(e.dataTransfer.files ?? []));
          }}
          data-testid="batch-dropzone"
          className={`rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors ${
            dragging ? "border-blue-500" : "border-themed"
          }`}
          style={dragging ? { backgroundColor: tint("--color-primary", 10) } : undefined}
        >
          <UploadCloud className="mx-auto h-6 w-6 text-blue-500 dark:text-blue-400" aria-hidden />
          <p className="mt-2 text-sm font-medium text-themed">
            {dragging ? "Drop the files here" : "Drop everything here"}
          </p>
          <p className="mt-0.5 text-xs text-themed-dim">
            All the clips, photos and sounds for all the videos. You group them on the
            next screen. Up to {MAX_STAGED_FILES} files.
          </p>
          <label
            htmlFor={inputId}
            className="mt-3 inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-themed px-3 text-xs font-medium text-themed hover:bg-[var(--surface-secondary)]"
          >
            Or choose files
          </label>
          <input
            id={inputId}
            type="file"
            multiple
            accept={EDIT_ASSET_ACCEPT_ATTRIBUTE}
            className="sr-only"
            data-testid="batch-file-input"
            onChange={(e) => {
              const picks = Array.from(e.target.files ?? []);
              e.target.value = "";
              addFiles(picks);
            }}
          />
        </div>

        {error ? (
          <p
            data-testid="batch-error"
            className="rounded-lg px-3 py-2 text-xs text-red-700 dark:text-red-300"
            style={{ backgroundColor: tint("--color-danger", 12) }}
          >
            {error}
          </p>
        ) : null}

        {staged.length > 0 ? (
          <>
            <p className="text-xs text-themed-dim" data-testid="batch-staged-count">
              {staged.length} {staged.length === 1 ? "file" : "files"} ready to group.
            </p>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setGroups((prev) => (prev.length === 0 ? newClipGroup(prev) : prev));
                setScreen("organise");
              }}
              data-testid="batch-to-organise"
            >
              Group them into videos
            </Button>
          </>
        ) : null}
      </div>
    );
  }

  // ── Screen 3: results ────────────────────────────────────────────────────
  if (screen === "results") {
    const retryable = retryableRefs(outcomes);
    return (
      <div className="flex flex-col gap-3" data-testid="batch-clips-handoff">
        <p className="text-sm font-medium text-themed" data-testid="batch-summary">
          {batchSummaryLine(outcomes)}
        </p>
        <ul className="flex flex-col gap-1.5" data-testid="batch-results">
          {outcomes.map((o) => {
            const n = groups.findIndex((g) => g.id === o.ref) + 1;
            return (
              <li
                key={o.ref}
                data-testid={`batch-result-${o.ref}`}
                className="rounded-lg border border-themed px-2.5 py-2 text-xs"
                style={{
                  backgroundColor: tint(o.ok ? "--color-success" : "--color-danger", 8),
                }}
              >
                <span className="font-medium text-themed">Video {n > 0 ? n : "?"}</span>{" "}
                <span className="text-themed-dim">
                  {o.ok ? "sent to your editor." : (o.message ?? "was not sent.")}
                </span>
              </li>
            );
          })}
        </ul>
        {retryable.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={running}
            onClick={() => void send(retryable, outcomes)}
            data-testid="batch-retry"
          >
            Retry the failures
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => setScreen("organise")}
          data-testid="batch-back-to-organise"
        >
          Back to the groups
        </Button>
      </div>
    );
  }

  // ── Screen 2: organise ───────────────────────────────────────────────────
  return (
    <div className="flex flex-col gap-3" data-testid="batch-clips-handoff">
      {/* The pile FIRST. It empties as the creator files things, and that
          emptying is the progress indicator. */}
      <section
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDropInto(null)}
        data-testid={`batch-group-${UNASSIGNED}`}
        className="rounded-xl border border-themed p-3"
      >
        <h4 className="text-xs font-semibold text-themed">
          Not in a video yet ({pile.length})
        </h4>
        {pile.length === 0 ? (
          <p className="mt-1 text-[11px] text-themed-dim">
            Everything is filed. Nice.
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1.5">
            {pile.map((id) => {
              const item = byId.get(id);
              if (!item) return null;
              return (
                <FileRow
                  key={id}
                  item={item}
                  groups={groups}
                  current={null}
                  onMove={move}
                />
              );
            })}
          </ul>
        )}
      </section>

      {groups.map((group, index) => {
        const bytes = groupBytes(group, staged);
        return (
          <section
            key={group.id}
            onDragOver={(e) => e.preventDefault()}
            onDrop={onDropInto(group.id)}
            data-testid={`batch-group-${group.id}`}
            className="rounded-xl border border-themed p-3"
            style={{ backgroundColor: tint("--color-primary", 4) }}
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-themed">
                Video {index + 1}{" "}
                <span className="font-normal text-themed-dim">
                  ({group.fileIds.length}/{MAX_EDIT_ASSETS_PER_POST} · {formatBytes(bytes)})
                </span>
              </h4>
              <button
                type="button"
                onClick={() => setGroups((prev) => removeClipGroup(prev, group.id))}
                aria-label={`Delete video ${index + 1}`}
                data-testid={`batch-delete-${group.id}`}
                className="rounded-md p-1.5 text-themed-dim hover:text-red-600 dark:hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
            {bytes > MAX_EDIT_ASSET_TOTAL_BYTES ? (
              <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                This video is over {formatBytes(MAX_EDIT_ASSET_TOTAL_BYTES)}. Move some
                files out or it will be refused.
              </p>
            ) : null}
            {group.fileIds.length === 0 ? (
              <p className="mt-1 text-[11px] text-themed-dim">
                Drag files here, or pick this video next to a file above.
              </p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5">
                {group.fileIds.map((id) => {
                  const item = byId.get(id);
                  if (!item) return null;
                  return (
                    <FileRow
                      key={id}
                      item={item}
                      groups={groups}
                      current={group.id}
                      onMove={move}
                    />
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={groups.length >= MAX_CLIP_GROUPS}
          onClick={() => setGroups((prev) => newClipGroup(prev))}
          data-testid="batch-add-group"
        >
          <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          Another video
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => setScreen("stage")}
          data-testid="batch-add-more-files"
        >
          Add more files
        </Button>
      </div>

      {access.editors.length > 1 ? (
        <label className="flex flex-col gap-1">
          <span className="text-xs text-themed-dim">
            Who gets all of these?
          </span>
          <select
            value={selectedEditorId ?? ""}
            disabled={running}
            onChange={(e) => setPicked(e.target.value)}
            data-testid="batch-editor-picker"
            className="min-h-9 rounded-md border border-themed bg-transparent px-2 py-1 text-xs text-themed disabled:opacity-50"
          >
            {access.editors.map((e) => (
              <option key={e.userId} value={e.userId}>
                {e.name ?? "Your editor"}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {pile.length > 0 ? (
        <p className="text-[11px] text-themed-dim" data-testid="batch-leftover-warning">
          {pile.length} {pile.length === 1 ? "file is" : "files are"} not in a video.
          Anything left there is not sent.
        </p>
      ) : null}

      {error ? (
        <p
          data-testid="batch-error"
          className="rounded-lg px-3 py-2 text-xs text-red-700 dark:text-red-300"
          style={{ backgroundColor: tint("--color-danger", 12) }}
        >
          {error}
        </p>
      ) : null}

      {running && progress ? (
        <div className="flex flex-col gap-1.5" data-testid="batch-progress">
          <div className="flex items-center gap-2">
            <RippleLoader variant="inline" hideLabel size={16} />
            <span className="text-xs text-themed">
              Sending video {progress.groupIndex} of {progress.groupTotal}
              {progress.filename ? `: ${progress.filename}` : ""}
            </span>
          </div>
          <div
            className="h-1 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: tint("--color-primary", 15) }}
          >
            <div
              className="h-full rounded-full bg-blue-500"
              style={{ width: `${progress.filePct}%` }}
            />
          </div>
        </div>
      ) : null}

      <Button
        type="button"
        size="sm"
        disabled={running || blocked !== null}
        title={blocked ?? undefined}
        onClick={() => void send()}
        data-testid="batch-send"
      >
        {running
          ? "Sending…"
          : `Send ${nonEmpty.length} ${nonEmpty.length === 1 ? "video" : "videos"} to my editor`}
      </Button>
      {blocked ? (
        <span className="text-xs text-themed-dim" data-testid="batch-blocked-reason">
          {blocked}
        </span>
      ) : null}
    </div>
  );
}

/**
 * One file, with BOTH move paths.
 *
 * The `<select>` is the PRIMARY one and the drag is the extra: `dragstart`
 * does not exist on touch, so a drag-only organiser is unusable on the phone
 * the clips were shot on. Full groups stay LISTED but disabled, because
 * hiding them makes a full video look deleted.
 */
function FileRow({
  item,
  groups,
  current,
  onMove,
}: {
  readonly item: StagedFile;
  readonly groups: readonly ClipGroup[];
  readonly current: string | null;
  readonly onMove: (fileId: string, targetId: string | null) => void;
}) {
  const Icon = KIND_ICON[item.kind] ?? Film;
  return (
    <li
      draggable
      onDragStart={(e) => e.dataTransfer.setData("text/plain", item.id)}
      data-testid="batch-file-row"
      className="flex items-center gap-2.5 rounded-lg border border-themed px-2.5 py-2"
    >
      <Icon className="h-4 w-4 shrink-0 text-blue-500 dark:text-blue-400" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium text-themed">{item.file.name}</p>
        <p className="text-[11px] text-themed-dim">{formatBytes(item.sizeBytes)}</p>
      </div>
      <select
        value={current ?? UNASSIGNED}
        aria-label={`Which video ${item.file.name} belongs to`}
        data-testid={`batch-assign-${item.id}`}
        onChange={(e) =>
          onMove(item.id, e.target.value === UNASSIGNED ? null : e.target.value)
        }
        className="shrink-0 rounded-md border border-themed bg-transparent px-1.5 py-1 text-[11px] text-themed"
      >
        <option value={UNASSIGNED}>Not in a video</option>
        {groups.map((g, i) => (
          <option
            key={g.id}
            value={g.id}
            disabled={g.id !== current && groupIsFull(g)}
          >
            Video {i + 1}
          </option>
        ))}
      </select>
    </li>
  );
}
