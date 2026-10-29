"use client";

/**
 * BatchOrganiseScreen — the PLAN path's batch step body: one pile of material,
 * sorted into the videos it will become.
 *
 * Owner, 2026-08-20, with a screenshot of the two-card "What are you making?"
 * screen: *"when I hit post or plan there should be a single video or batch
 * video option just like v2"*. This is the screen behind "Many at once" on the
 * Plan path.
 *
 * ── Provenance ──────────────────────────────────────────────────────────────
 * Ported from V2's `components/posts/composer/BatchOrganiseScreen.tsx`, which
 * the owner asked for by name on that branch: *"theres a organzing tool that
 * assigns clips to certain videos so the editors know what clips to use for the
 * video … I was on the bulk plan vid option, thats where the organizer should
 * be, the single plan vid should obviouslly just get materials for that one
 * video"*. So it is BULK ONLY: the single Plan flow collects material for its
 * one video and has nothing to organise.
 *
 * What changed on the way across:
 *   - V2 staged files by their SERVER storage path, because its bulk route
 *     uploaded before it created anything. Main's uploader is
 *     `POST /api/posts/[id]/edit-assets`, which needs a post to exist first, so
 *     the tray here holds the browser's own `File` objects and a CLIENT key
 *     stands in for `storagePath`. Nothing leaves the browser until the whole
 *     batch has cleared its gate, which is the stronger order anyway: a refused
 *     batch costs zero uploads.
 *   - V2's `IngredientKind` → main's `EditAssetKind` (lib/editing/edit-assets).
 *   - V2's Back / Continue footer is GONE. This is a step BODY inside
 *     `NewVideoComposer`, so the composer's own dots, Back and Continue drive
 *     it — one navigation control, not two.
 *   - V2's design tokens (`text-control`, `text-mono-data`, `--hairline`) do
 *     not exist on main and compile to nothing. Replaced with main's.
 *   - Every credit concept. There are none in this loop; a batch hand-off
 *     costs nothing, so there is no total to quote.
 *
 * ── The rules are NOT here ──────────────────────────────────────────────────
 * `lib/planner/material-groups.ts` owns "one clip belongs to exactly one
 * video" ({@link assignMaterial} removes before it adds) and "the pile is
 * derived, never stored" ({@link unassignedPaths}). This component calls them.
 * The whole-batch refusal is `lib/planner/batch-handoff.ts`, evaluated by the
 * composer and handed down as {@link BatchOrganiseScreenProps.blocked} so the
 * batch is refused as ONE thing before anything is created.
 *
 * ── Two ways to move a file, and the select is the primary one ──────────────
 * Drag and drop is what the owner pictured and it is wired (native HTML5, no
 * library). But `dragstart` does not exist on touch, so at 390px a drag-only
 * organiser is an organiser that cannot be used. Every row therefore carries a
 * dropdown (`SelectField`) naming its video, which is also the keyboard and screen reader
 * path. Both call the same one function.
 *
 * ⚠️ Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently. Every
 * translucent fill below is `color-mix(in srgb, …)`.
 */
import { useCallback, useRef, useState, type DragEvent } from "react";
import { Clapperboard, FileAudio, Film, Image as ImageIcon, Plus, Trash2, UploadCloud, X } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/SelectField";
import { EditorNoteField } from "@/components/editing/EditorNoteField";
import {
  EDIT_ASSET_ACCEPT_ATTRIBUTE,
  editAssetKindFromMime,
  formatBytes,
  type EditAssetKind,
} from "@/lib/editing/edit-assets";
import {
  MAX_MATERIAL_PER_VIDEO,
  MAX_MATERIAL_VIDEOS,
  materialVideoIsFull,
  unassignedPaths,
  videoLabel,
  type MaterialVideo,
  type StagedMaterial,
} from "@/lib/planner/material-groups";

/**
 * One file waiting in the browser.
 *
 * `storagePath` is a CLIENT key here, minted by {@link stageBatchFiles} — see
 * the provenance note above. It is still the identity, so two files the creator
 * named the same stay separately assignable.
 */
export interface StagedBatchFile extends StagedMaterial {
  readonly file: File;
}

const KIND_ICON: Record<EditAssetKind, typeof Film> = {
  VIDEO: Film,
  IMAGE: ImageIcon,
  AUDIO: FileAudio,
};

/** The pile's own drop target id. Not a video, and deliberately not `null` on
 *  the wire: `dataTransfer` only carries strings. */
const PILE = "__unassigned__";

/** A translucent fill that actually compiles on Tailwind 3.4.19. */
function tint(token: string, percent: number): string {
  return `color-mix(in srgb, var(${token}) ${percent}%, transparent)`;
}

/**
 * Turn dropped files into tray rows, skipping the types the server would
 * refuse anyway (`editAssetKindFromMime` is the SAME allowlist
 * `POST /api/posts/[id]/edit-assets` enforces, so the tray can never hold a
 * file the upload will reject).
 *
 * `nextKey` keeps client keys unique across several drops in one session — an
 * index into `files` alone would re-mint `file-1` on the second drop and the
 * board would silently re-point at the new file.
 */
export function stageBatchFiles(
  files: readonly File[],
  nextKey: number,
): { readonly staged: readonly StagedBatchFile[]; readonly skipped: readonly string[] } {
  const staged: StagedBatchFile[] = [];
  const skipped: string[] = [];
  let key = nextKey;
  for (const file of files) {
    const kind = editAssetKindFromMime(file.type);
    if (!kind) {
      skipped.push(file.name);
      continue;
    }
    staged.push({
      storagePath: `staged-${key}`,
      filename: file.name,
      kind,
      sizeBytes: file.size,
      file,
    });
    key += 1;
  }
  return { staged, skipped };
}

export interface BatchOrganiseScreenProps {
  /**
   * ⛳ `StagedMaterial`, NOT `StagedBatchFile` — this board never touches the
   * `File`.
   *
   * It reads `storagePath`, `filename`, `kind` and `sizeBytes` and nothing
   * else, and the extra required `file` on `StagedBatchFile` was describing its
   * two ORIGINAL callers rather than this component's own need. Those callers
   * (`NewVideoComposer`, `BatchSendToEditorPanel`) stage client-side through
   * `stageBatchFiles`, which mints a PLACEHOLDER `storagePath: "staged-N"` and
   * keeps the File to upload later — so for them the File is genuinely in hand.
   *
   * `BatchPlanPanel` is the third caller and it works the other way round: its
   * material goes up through the ingredient presign handshake AT STAGING TIME,
   * so what it holds is the SERVER'S key and there is no File left to carry.
   * Both are legitimate; the board is indifferent, so the prop says so.
   * `StagedBatchFile extends StagedMaterial`, so the first two callers are
   * unchanged.
   */
  readonly material: readonly StagedMaterial[];
  readonly videos: readonly MaterialVideo[];
  /** Files the creator just dropped or picked. */
  /**
   * ⛳ OPTIONAL, AND ITS ABSENCE IS MEANINGFUL — the same idiom
   * `BatchSourceScreenProps.onAddEmptyRow` already uses in this area.
   *
   * The composer and the send-to-editor panel stage files HERE, so the board is
   * also their drop target. `BatchPlanPanel` stages on the screen BEFORE this
   * one (its material is already uploaded through the ingredient presign
   * handshake by the time the board opens), so it passes nothing and the
   * add affordance is not rendered rather than rendered dead.
   */
  readonly onAdd?: (files: readonly File[]) => void;
  /** Take a file out of the tray entirely. */
  /** Optional for the same reason as `onAdd` — a board that cannot add cannot
   *  take back either; the tray owner does it. */
  readonly onRemove?: (storagePath: string) => void;
  /** `null` sends it back to the pile. */
  readonly onAssign: (storagePath: string, videoId: string | null) => void;
  readonly onNewVideo: () => void;
  readonly onRemoveVideo: (videoId: string) => void;
  /**
   * The whole-batch refusal, already worded by
   * `lib/planner/batch-handoff.ts`. Rendered as VISIBLE text, never a tooltip:
   * a control that refuses with a blank space is the defect this area has
   * already shipped twice (lib/editor/send-clips-copy.ts).
   */
  readonly blocked?: string | null;
  /**
   * The footer. Rendered ONLY when `onNext` is given.
   *
   * The composer and the send-to-editor panel own their own Back/Continue
   * outside this board, so they pass neither and nothing is drawn.
   * `BatchPlanPanel` has no footer of its own on this screen, so it passes both
   * and the board draws one — disabled while `blocked`, which is what stops a
   * batch with an empty video walking forward.
   */
  readonly onBack?: () => void;
  readonly onNext?: () => void;
  /**
   * ⛳ THE REFERENCE VIDEO, ON THE VIDEO IT BELONGS TO.
   *
   * Owner, 2026-08-28: *"Also what do you mean, 'reference video' for all of
   * them? … Each single video should have a reference video"*. The send panel
   * asked once, for the whole batch, and four videos cut like four different
   * references cannot share one answer.
   *
   * The three props are supplied TOGETHER or not at all: a board that cannot
   * pick cannot clear either, and the Plan path's own reference step already
   * owns this question one screen along, so it passes none and nothing is
   * drawn. `title` is what the picked reference is called; `null` means it has
   * no title, not that nothing is picked.
   */
  readonly referenceFor?: (videoId: string) => { readonly title: string | null } | null;
  readonly onPickReference?: (videoId: string) => void;
  readonly onClearReference?: (videoId: string) => void;
  /**
   * The rail this board is sending on REFUSES a video with no reference
   * (`createEditRequest` → `NO_REFERENCE_VIDEO`). Marks the cards that are
   * missing one, on the card, never as a banner over the whole board.
   */
  readonly referenceRequired?: boolean;
  /**
   * One optional note per video, for a rail where each video is its own job
   * (the named editor). Supplied together or not at all; absent draws nothing.
   * Returning null hides the field on that one card.
   */
  readonly noteFor?: (videoId: string) => string | null;
  readonly onNoteChange?: (videoId: string, note: string) => void;
}

export function BatchOrganiseScreen({
  material,
  videos,
  onAdd,
  onRemove,
  onAssign,
  onNewVideo,
  onRemoveVideo,
  blocked = null,
  onBack,
  onNext,
  referenceFor,
  onPickReference,
  onClearReference,
  referenceRequired = false,
  noteFor,
  onNoteChange,
}: BatchOrganiseScreenProps) {
  /** The card the pointer is currently over, so the drop target is visible. */
  const [dragOver, setDragOver] = useState<string | null>(null);
  /** True while a file is being dragged from OUTSIDE the page. */
  const [fileDrag, setFileDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const byPath = new Map(material.map((m) => [m.storagePath, m]));
  const unassigned = unassignedPaths(material, videos);

  const addFiles = useCallback(
    (list: FileList | null) => {
      if (!list || list.length === 0) return;
      onAdd?.(Array.from(list));
    },
    [onAdd],
  );

  /**
   * ONE handler for both kinds of drop. A drag carrying files came from the
   * desktop and means "add these"; a drag carrying our own `text/plain` key
   * came from a tray row and means "move that one". Splitting them into two
   * drop zones is how a creator ends up dropping footage onto a video card and
   * watching nothing happen.
   */
  const drop = (videoId: string | null) => (e: DragEvent) => {
    e.preventDefault();
    setDragOver(null);
    setFileDrag(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFiles(e.dataTransfer.files);
      return;
    }
    const path = e.dataTransfer.getData("text/plain");
    if (path) onAssign(path, videoId);
  };
  const allowDrop = (key: string) => (e: DragEvent) => {
    e.preventDefault();
    setDragOver(key);
  };

  const row = (path: string, inVideo: string | null) => {
    const m = byPath.get(path);
    if (!m) return null;
    const Icon = KIND_ICON[m.kind] ?? Film;
    return (
      <li
        key={path}
        draggable
        onDragStart={(e) => e.dataTransfer.setData("text/plain", path)}
        className="flex items-center gap-2 border-b border-themed px-3 py-2 last:border-b-0"
      >
        <Icon
          className="h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]"
          aria-hidden
        />
        {/* `min-w-0` + `truncate` is what keeps a 90-character filename from
            pushing the select off the card at 390px. */}
        <span className="min-w-0 flex-1 truncate text-xs text-themed">
          {m.filename}
        </span>
        <span className="hidden shrink-0 text-xs tabular-nums text-themed-dim sm:inline">
          {formatBytes(m.sizeBytes)}
        </span>
        <SelectField
          value={inVideo ?? ""}
          onValueChange={(v) => onAssign(path, v || null)}
          aria-label={`Which video ${m.filename} belongs to`}
          data-testid={`batch-assign-${path}`}
          className="h-8 w-auto max-w-[9rem] shrink-0 px-2 py-1 text-xs"
          options={[
            { value: "", label: "Unassigned" },
            ...videos.map((v, i) => ({
              value: v.id,
              label: videoLabel(v, i),
              // A full video is still listed, so its name does not vanish
              // mid-task, but it cannot be chosen.
              disabled: v.id !== inVideo && materialVideoIsFull(v),
            })),
          ]}
        />
        <button
          type="button"
          onClick={() => onRemove?.(path)}
          aria-label={`Remove ${m.filename}`}
          className="shrink-0 rounded-md p-1 text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </li>
    );
  };

  return (
    <div className="space-y-4" data-testid="batch-organise">
      {/* ── THE DROP ZONE ─────────────────────────────────────────────────
          Many files, mixed types. Nothing uploads here: the files wait in the
          browser until the whole batch has cleared its gate. */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setFileDrag(true);
        }}
        onDragLeave={() => setFileDrag(false)}
        onDrop={drop(null)}
        style={
          fileDrag ? { backgroundColor: tint("--color-primary", 6) } : undefined
        }
        className={`rounded-2xl border border-dashed px-4 py-6 text-center transition-colors ${
          fileDrag ? "border-[var(--color-primary)]" : "border-themed"
        }`}
      >
        <UploadCloud className="mx-auto h-6 w-6 text-themed-dim" aria-hidden />
        <p className="mt-2 text-sm font-medium text-themed">
          Drop all of your material here
        </p>
        <p className="mt-0.5 text-xs text-themed-dim">
          Clips, photos and sound. Sort them into videos below.
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-3"
          onClick={() => inputRef.current?.click()}
        >
          Choose files
        </Button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={EDIT_ASSET_ACCEPT_ATTRIBUTE}
          className="hidden"
          data-testid="batch-organise-input"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {/* ── THE PILE ─────────────────────────────────────────────────────
          It is the thing that empties. A creator who has sorted everything
          sees it collapse to its done state, which is the whole progress
          indicator this screen needs. */}
      {material.length > 0 && (
        <div
          data-testid="batch-unassigned"
          onDragOver={allowDrop(PILE)}
          onDragLeave={() => setDragOver(null)}
          onDrop={drop(null)}
          style={
            dragOver === PILE
              ? { backgroundColor: tint("--color-primary", 6) }
              : undefined
          }
          className={`rounded-xl border p-3 transition-colors ${
            dragOver === PILE ? "border-[var(--color-primary)]" : "border-themed"
          }`}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-sm font-medium text-themed">Unassigned</span>
            <span className="text-xs tabular-nums text-themed-dim">
              {unassigned.length} of {material.length}
            </span>
          </div>
          {unassigned.length === 0 ? (
            <p className="mt-2 text-xs text-themed-muted">
              Everything is sorted.
            </p>
          ) : (
            <ul className="mt-2 rounded-lg border border-themed">
              {unassigned.map((p) => row(p, null))}
            </ul>
          )}
        </div>
      )}

      {/* ── THE VIDEOS ───────────────────────────────────────────────────
          ⛳ THE HEADER IS THE HIERARCHY. Owner, 2026-08-27: *"this ui in the
          planning video flow is broken"* — with three empty groups the screen
          was an undifferentiated column of same-weight bordered boxes, and
          nothing said where the drop area stopped and the list began. One
          label with a count does that, and it is also where "New video" now
          lives: an add control at the TOP of the thing it adds to reads as
          part of the list instead of as a sixth stray box under it. */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-themed">
          Videos
          <span className="ml-1.5 text-xs tabular-nums text-themed-dim">
            {videos.length}
          </span>
        </span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onNewVideo}
          disabled={videos.length >= MAX_MATERIAL_VIDEOS}
          data-testid="batch-organise-new-video"
        >
          <Plus className="mr-1.5 h-4 w-4" aria-hidden />
          New video
        </Button>
      </div>
      {videos.length === 0 ? (
        <p
          data-testid="batch-organise-empty"
          className="rounded-xl border border-dashed border-themed px-4 py-8 text-center text-xs text-themed-muted"
        >
          No videos yet. Add one, then drag material into it, or pick it from
          the menu on each file.
        </p>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {videos.map((video, i) => (
            <li
              key={video.id}
              data-testid={`batch-video-${video.id}`}
              onDragOver={allowDrop(video.id)}
              onDragLeave={() => setDragOver(null)}
              onDrop={drop(video.id)}
              style={
                dragOver === video.id
                  ? { backgroundColor: tint("--color-primary", 6) }
                  : undefined
              }
              // min-w-0: a grid item's min-width is auto, so a long filename
              // inflated the card past its 284px column at 390px and pushed
              // every per-file picker off screen.
              className={`min-w-0 rounded-xl border px-3 transition-colors ${
                video.materialPaths.length === 0 ? "py-2" : "py-3"
              } ${
                dragOver === video.id
                  ? "border-[var(--color-primary)]"
                  : "border-themed"
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                {/* ⛳ THE NAME THE CREATOR TYPED ON THE LIST STEP. Owner:
                    *"when I renamed them why doesnt it reflect the names on the
                    next page"* — this screen built its own "Video N" and was
                    the one in their screenshot. `videoLabel` is now the only
                    thing that answers "what is this video called". */}
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-themed">
                  {videoLabel(video, i)}
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-xs tabular-nums text-themed-dim">
                    {video.materialPaths.length}/{MAX_MATERIAL_PER_VIDEO}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveVideo(video.id)}
                    aria-label={`Delete ${videoLabel(video, i)}`}
                    className="rounded-md p-1 text-themed-dim transition-colors hover:text-[var(--color-danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              </div>
              {/* ⛳ ONE REFERENCE PER CARD, NOT ONE PER BATCH. It opens the
                  SAME inspiration slide-out the single flow uses (the panel
                  above owns it) rather than asking for a pasted link, which is
                  what the owner rejected: *"it should use the reference video
                  slide out selector not like forcing someone to paste in the
                  Instagram or Tik Tok link"*. */}
              {referenceFor && onPickReference ? (
                (() => {
                  const picked = referenceFor(video.id);
                  const needed =
                    referenceRequired &&
                    !picked &&
                    video.materialPaths.length > 0;
                  return (
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onPickReference(video.id)}
                        data-testid={`batch-pick-reference-${video.id}`}
                        className={`min-h-8 min-w-0 flex-1 truncate rounded-md border px-2 py-1 text-left text-xs transition-colors hover:bg-[var(--surface-hover)] ${
                          picked
                            ? "border-themed text-themed"
                            : needed
                              ? "border-[color-mix(in_srgb,var(--color-warning)_50%,transparent)] text-themed"
                              : "border-dashed border-themed text-themed-muted hover:text-themed"
                        }`}
                      >
                        <Clapperboard
                          className="mr-1.5 inline h-3.5 w-3.5 align-[-2px] text-themed-dim"
                          aria-hidden
                        />
                        {picked
                          ? picked.title?.trim() || "Reference added"
                          : needed
                            ? "Pick a reference"
                            : "Reference video"}
                      </button>
                      {picked && onClearReference ? (
                        <button
                          type="button"
                          onClick={() => onClearReference(video.id)}
                          aria-label={`Remove the reference on ${videoLabel(video, i)}`}
                          className="shrink-0 rounded-md p-1 text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </div>
                  );
                })()
              ) : null}
              {/* ⛔ NO "Nothing in this one yet." Owner, 2026-09-01. The empty
                  card is NOT a void without it: it keeps its name, its `0/N`
                  counter, its reference button and its delete control, and it
                  is the drop target itself — the count is the emptiness, said
                  in fewer characters. The card also drops to the tighter `py-2`
                  padding above, so nothing is left holding the gap open. */}
              {video.materialPaths.length > 0 ? (
                <ul className="mt-2 rounded-lg border border-themed">
                  {video.materialPaths.map((p) => row(p, video.id))}
                </ul>
              ) : null}
              {noteFor && onNoteChange && noteFor(video.id) !== null ? (
                <EditorNoteField
                  className="mt-2"
                  rows={2}
                  value={noteFor(video.id) ?? ""}
                  onChange={(text) => onNoteChange(video.id, text)}
                  testId={`batch-video-note-${video.id}`}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {/* ⛳ BUILT AS YOU GO — no count is ever asked for up front. The control
          moved into the list header above; only its ceiling note is left, and
          it is only ever rendered when the control is actually dead. */}
      {videos.length >= MAX_MATERIAL_VIDEOS && (
        <p className="text-xs text-themed-dim">
          One batch carries at most {MAX_MATERIAL_VIDEOS} videos.
        </p>
      )}

      {unassigned.length > 0 && videos.length > 0 && (
        <p
          data-testid="batch-organise-leftover"
          className="text-xs text-themed-muted"
        >
          {unassigned.length} file{unassigned.length === 1 ? "" : "s"} still
          unassigned. Anything left here does not go with these videos.
        </p>
      )}

      {/* ⛳ ONE SENTENCE FOR THE WHOLE BATCH. Worded by
          lib/planner/batch-handoff.ts, so the refusal shown here and the one
          the send loop would hit are the same rule fed the same shape. */}
      {blocked && (
        <p
          role="status"
          data-testid="batch-organise-blocked"
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] px-3 py-2 text-xs text-themed"
          style={{ backgroundColor: "color-mix(in srgb, var(--color-warning) 10%, transparent)" }}
        >
          {blocked}
        </p>
      )}

      {onNext && (
        <div className="flex items-center justify-between gap-3">
          {onBack ? (
            <Button variant="secondary" onClick={onBack}>
              Back
            </Button>
          ) : (
            <span />
          )}
          <Button
            onClick={onNext}
            disabled={blocked !== null}
            data-batch-organised=""
          >
            Continue with {videos.length} video{videos.length === 1 ? "" : "s"}
          </Button>
        </div>
      )}
    </div>
  );
}
