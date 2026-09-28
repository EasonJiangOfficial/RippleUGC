"use client";

/**
 * ClipsHandoffPanel — the MANY-FILES, MIXED-TYPES hand-off to an editor.
 *
 * Owner, 2026-08-19, two complaints in one:
 *   *"for editing people are going to upload multiple clips, videos, images,
 *   sounds, etc right?"* and *"theres not even an option to drag files to
 *   upload to send to editor"*.
 *
 * Both were true. The hand-off attached ONE video id and there was no drop
 * zone anywhere. This panel is the whole creator side of the fix: a drop zone
 * that takes many files of three families at once, a list with each file's
 * name, kind, size, live progress and a Remove control, and the send control
 * itself as `children`.
 *
 * ── THE SEND-TO-EDITOR TOGGLE ─────────────────────────────────────────────
 * Owner: *"add a toggle thats toggled on by default which is send to editor,
 * people can turn it off if they want"*.
 *
 * PER-POST, and NOT the global switch. `User.autoEditingEnabled`
 * (components/settings/AutoEditingCard.tsx) already decides whether this whole
 * area exists at all — with it off, `useSendClipsAccess().autoEditingEnabled`
 * is false and the caller renders nothing. This toggle sits INSIDE that, and
 * answers a different question: does the footage on THIS post go to an editor,
 * or is the creator just attaching their own material?
 *
 * With it OFF there is no uploader: no drop zone, no "Choose multiple files".
 * toggle itself and any files already attached stay on screen.
 *
 * It is LOCAL STATE, with NO new column, on purpose. The persisted fact is
 * already the post's own phase: sending is a `footageAction: "HAND_OFF"` PATCH,
 * so "off" simply means that PATCH is never made and the files stay on the
 * post. A column would be a second, weaker record of a decision the post
 * already carries — and a defaulted one would retro-stamp every existing row,
 * the trap `creatorRequireApproval` documents in the schema.
 *
 * ── STYLE CONSTRAINTS THAT ARE NOT NEGOTIABLE HERE ───────────────────────
 *   · The retired spinner idiom is banned repo-wide (a guard scans for it):
 *     progress here is a real bar, and the busy state is `RippleLoader`.
 *   · Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently. Every
 *     translucent fill below is `color-mix(in srgb, var(--x) NN%, transparent)`
 *     in an inline style for exactly that reason.
 *   · No em dashes in anything a creator reads.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useId,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import { FileAudio, Image as ImageIcon, Film, Trash2, UploadCloud } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Toggle } from "@/components/ui/Toggle";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import {
  EDIT_ASSET_ACCEPT_ATTRIBUTE,
  MAX_EDIT_ASSETS_PER_POST,
  MAX_EDIT_ASSET_TOTAL_BYTES,
  editAssetKindFromMime,
  formatBytes,
  type EditAssetKind,
} from "@/lib/editing/edit-assets";
import {
  deleteEditAsset,
  isUploadCancelled,
  uploadEditAssetFile,
} from "@/lib/upload/edit-asset-upload";

/** One row in the list: either already stored, or still going up. */
interface AssetRow {
  readonly id: string;
  readonly filename: string;
  readonly kind: string;
  readonly sizeBytes: number;
  /** 0-100 while uploading; null once the file is stored. */
  readonly progress: number | null;
}

const KIND_ICON: Record<EditAssetKind, typeof Film> = {
  VIDEO: Film,
  IMAGE: ImageIcon,
  AUDIO: FileAudio,
};

const KIND_LABEL: Record<EditAssetKind, string> = {
  VIDEO: "Clip",
  IMAGE: "Photo",
  AUDIO: "Sound",
};

function iconFor(kind: string) {
  return KIND_ICON[kind as EditAssetKind] ?? Film;
}

function labelFor(kind: string): string {
  return KIND_LABEL[kind as EditAssetKind] ?? "File";
}

/**
 * Does the panel above us hold at least one STORED file?
 *
 * `null` means "there is no panel here", so the caller keeps whatever
 * predicate it used before. This exists because the hand-off control was
 * gated on `hasVideo` (`ScheduledPost.videoId`), and the assets this panel
 * uploads are NOT that column: with the panel mounted, a creator who dropped
 * six clips would still be told "Attach your clips to this post first".
 */
export interface EditAssetReadiness {
  readonly hasStoredAssets: boolean;
  readonly hasPendingUploads: boolean;
}

const EditAssetCountContext = createContext<EditAssetReadiness | null>(null);

export function useHasEditAssets(): EditAssetReadiness | null {
  return useContext(EditAssetCountContext);
}

/** A translucent fill that actually compiles on Tailwind 3.4.19. */
function tint(token: string, percent: number): string {
  return `color-mix(in srgb, var(${token}) ${percent}%, transparent)`;
}

export interface ClipsHandoffPanelProps {
  /** The post these files hang off. Null on a draft that does not exist yet. */
  readonly postId: string | null;
  /**
   * Creates the post on demand so the first dropped file has somewhere to go.
   * The Plan flow needs it: the composer collects a whole brief before any row
   * is written.
   */
  readonly ensurePostId?: () => Promise<string | null>;
  /** Keep upload state and work alive without exposing the uploader. */
  readonly hidden?: boolean;
  /** The send control. Rendered ONLY while the toggle is on. */
  readonly children?: ReactNode;
  /**
   * Show the per-post "Send these to my editor" switch. Default true: on a
   * post or in the planner, handing off is one choice among several.
   * ⛔ FALSE ON THE EDITING PAGE. Owner, 2026-09-28: *"This page is literally
   * meant for editing. Why is there a toggle to send to the editor? ... Remove
   * the toggle and just have it on by default."* Without the switch the
   * hand-off is simply on.
   */
  readonly showSendToggle?: boolean;
}

export function ClipsHandoffPanel({
  postId,
  ensurePostId,
  hidden = false,
  children,
  showSendToggle = true,
}: ClipsHandoffPanelProps) {
  const access = useSendClipsAccess();
  const inputId = useId();

  const [resolvedPostId, setResolvedPostId] = useState<string | null>(postId);
  const [storedRows, setRows] = useState<AssetRow[]>([]);
  const owner = useRef(postId);
  const previousProp = useRef(postId);
  const scope = useRef(0);
  const removedIds = useRef(new Set<string>());
  // A new post must never inherit the old post's Send eligibility, even in
  // the render before its loading effect runs.
  const rows = postId !== previousProp.current || (postId !== null && postId !== resolvedPostId) ? [] : storedRows;
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Default ON. The creator opened a screen titled "Hand your editor the clips";
  // arriving with the hand-off off would make the screen contradict itself.
  const [sendToEditor, setSendToEditor] = useState(true);

  useEffect(() => {
    const changed = previousProp.current !== null && previousProp.current !== postId;
    previousProp.current = postId;
    if (changed || (postId !== null && owner.current !== null && owner.current !== postId)) {
      scope.current++;
      removedIds.current.clear();
      setRows([]);
      setError(null);
    }
    owner.current = postId;
    setResolvedPostId(postId);
  }, [postId]);

  useEffect(() => () => {
    scope.current++;
    owner.current = null;
  }, []);

  // Load what is already attached. A creator who comes back to a row must see
  // the six clips they uploaded on Tuesday, not an empty box.
  useEffect(() => {
    if (!resolvedPostId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/posts/${resolvedPostId}/edit-assets`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          assets?: {
            id: string;
            filename: string;
            kind: string;
            sizeBytes: number;
            uploadedAt: string | null;
          }[];
        };
        if (cancelled || owner.current !== resolvedPostId) return;
        const loaded: AssetRow[] = (data.assets ?? [])
            .filter((a) => a.uploadedAt !== null)
            .map((a) => ({
              id: a.id,
              filename: a.filename,
              kind: a.kind,
              sizeBytes: a.sizeBytes,
              progress: null,
            }));
        // A list started before presign/confirm is a snapshot, not permission
        // to discard uploads completed while it was in flight.
        setRows((current) => {
          const merged = new Map(loaded.map((row) => [row.id, row]));
          for (const row of current) merged.set(row.id, row);
          return [...merged.values()].filter((row) => !removedIds.current.has(row.id));
        });
      } catch {
        /* a failed list is an empty list, not an error banner */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [resolvedPostId]);

  // Only CONFIRMED files count toward the used figure. Showing an in-flight
  // file's bytes as "used" would claim storage that does not exist yet.
  const storedBytes = rows
    .filter((r) => r.progress === null)
    .reduce((sum, r) => sum + r.sizeBytes, 0);

  const addFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0) return;
      const startedScope = scope.current;
      setError(null);

      let id = resolvedPostId;
      if (!id && ensurePostId) {
        setBusy(true);
        try {
          id = await ensurePostId();
        } finally {
          setBusy(false);
        }
        if (startedScope !== scope.current || (owner.current !== null && owner.current !== id)) return;
        if (id) {
          owner.current = id;
          setResolvedPostId(id);
        }
      }
      if (!id) {
        setError("Could not start this post, so there is nowhere to put the files yet.");
        return;
      }

      // Refuse the obviously-wrong types here so the creator learns immediately
      // rather than after a round trip. The SERVER allowlist is the authority
      // and this reads from the same table, so the two cannot drift.
      const rejected = files.filter((f) => editAssetKindFromMime(f.type) === null);
      const accepted = files.filter((f) => editAssetKindFromMime(f.type) !== null);
      if (rejected.length > 0) {
        setError(
          rejected.length === 1
            ? `${rejected[0].name} is not a type your editor can use. Add videos, photos, or sound files.`
            : `${rejected.length} files were not a type your editor can use. Add videos, photos, or sound files.`,
        );
      }

      // EVERY dropped file becomes a row IMMEDIATELY, before any transfer
      // starts. Dropping five files and seeing one appear reads as four files
      // lost; a queue that shows all five and fills them in reads as what it is.
      const queued = accepted.map((file) => ({
        file,
        tempId: `pending-${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
      }));
      setRows((prev) => [
        ...prev,
        ...queued.map(({ file, tempId }) => ({
          id: tempId,
          filename: file.name,
          kind: editAssetKindFromMime(file.type) ?? "VIDEO",
          sizeBytes: file.size,
          progress: 0,
        })),
      ]);

      // The TRANSFERS are serial. The server admits one file at a time under
      // the post's row lock anyway, and the shared part budget already spreads
      // bandwidth across concurrent parts, so firing twenty presigns at once
      // would only make the refusal order arbitrary.
      const stillOwned = () => scope.current === startedScope && owner.current === id;
      for (let i = 0; i < queued.length; i++) {
        if (!stillOwned()) return;
        const { file, tempId } = queued[i];
        try {
          const uploaded = await uploadEditAssetFile(id, file, {
            onProgress: (pct) => {
              if (stillOwned()) setRows((prev) =>
                prev.map((r) => (r.id === tempId ? { ...r, progress: pct } : r)),
              );
            },
          });
          if (!stillOwned()) return;
          setRows((prev) =>
            prev.filter((r) => r.id !== uploaded.assetId).map((r) =>
              r.id === tempId
                ? {
                    id: uploaded.assetId,
                    filename: uploaded.filename,
                    kind: uploaded.kind,
                    sizeBytes: uploaded.sizeBytes,
                    progress: null,
                  }
                : r,
            ),
          );
        } catch (e) {
          if (!stillOwned()) return;
          if (isUploadCancelled(e)) {
            setRows((prev) => prev.filter((r) => r.id !== tempId));
            continue;
          }
          // A refusal belongs to THIS file. A per-file size rule or a transient
          // transfer failure says nothing about the valid files behind it, and
          // even the aggregate byte cap can admit a smaller later file. Remove
          // only the failed row and let the serial queue test every neighbor.
          setRows((prev) => prev.filter((r) => r.id !== tempId));
          setError(e instanceof Error ? e.message : "That file could not be added.");
        }
      }
    },
    [ensurePostId, resolvedPostId],
  );

  const remove = useCallback(
    async (rowId: string) => {
      if (!resolvedPostId) return;
      const previous = rows.find((row) => row.id === rowId);
      const startedScope = scope.current;
      removedIds.current.add(rowId);
      setRows((prev) => prev.filter((r) => r.id !== rowId));
      try {
        await deleteEditAsset(resolvedPostId, rowId);
      } catch {
        if (scope.current !== startedScope || owner.current !== resolvedPostId) return;
        removedIds.current.delete(rowId);
        if (previous) setRows((current) => current.some((row) => row.id === rowId) ? current : [...current, previous]);
        setError("Could not remove that file. Try again.");
      }
    },
    [resolvedPostId, rows],
  );

  const onDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragging(false);
      void addFiles(Array.from(e.dataTransfer.files ?? []));
    },
    [addFiles],
  );

  const full = rows.length >= MAX_EDIT_ASSETS_PER_POST;
  // Null while SEVERAL editors are assigned: the picker inside the send
  // control is where the choice is made, so this toggle must not name one of
  // them and be contradicted a few pixels lower.
  const editorName =
    access.editors.length > 1 ? null : access.editorName?.trim() || null;

  // A handoff is valid only when there is confirmed footage AND the selected
  // batch has fully settled. Keeping an older confirmed file eligible while a
  // newer row is still uploading can unmount this panel mid-queue when Send
  // succeeds, leaving the rest of the creator's selection behind.
  const assetReadiness: EditAssetReadiness = {
    hasStoredAssets: rows.some((r) => r.progress === null),
    hasPendingUploads: rows.some((r) => r.progress !== null),
  };

  if (hidden) return null;

  return (
    <EditAssetCountContext.Provider value={assetReadiness}>
    <div className="flex flex-col gap-3" data-testid="clips-handoff-panel">
      {/* ── The per-post send-to-editor switch ─────────────────────────────
          ⛔ NO `description`. Owner, 2026-08-31, from a screenshot: the
          subtitle under this toggle is gone. The label plus the switch's own
          on/off state carry it; the sentence restated them at twice the
          height of the control it explained. Do not put one back. */}
      {showSendToggle ? (
      <Toggle
        checked={sendToEditor}
        onChange={setSendToEditor}
        tone="blue"
        size="sm"
        className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
        testId="send-to-editor-toggle"
        label={editorName ? `Send these to ${editorName}` : "Send these to my editor"}
      />
      ) : null}

      {/* ── The drop zone ─────────────────────────────────────────────────
          Owner, 2026-08-20: *"if this is off you shouldnt be allowed to upload
          clips that should disapear"*. With the toggle OFF the whole point of
          this panel is gone, so the uploader goes with it. The TOGGLE stays
          (it lives in this card, so hiding it would strand the creator with no
          way back on) and so does the list of files already attached, because
          taking those off screen reads as data loss. */}
      {sendToEditor ? (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        data-testid="clips-dropzone"
        data-dragging={dragging ? "true" : "false"}
        className={`rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors ${
          full ? "opacity-60" : ""
        } ${dragging ? "border-[var(--color-primary)]" : "border-themed"}`}
        style={
          dragging
            ? { backgroundColor: tint("--color-primary", 10) }
            : undefined
        }
      >
        <UploadCloud
          className="mx-auto h-6 w-6 text-[var(--link)]"
          aria-hidden
        />
        <p className="mt-2 text-sm font-medium text-themed">
          {dragging ? "Drop the files here" : "Drag your files here"}
        </p>
        <p className="mt-0.5 text-xs text-themed-dim">
          Videos, photos and sound files. Add as many as you need, up to{" "}
          {MAX_EDIT_ASSETS_PER_POST} files and {formatBytes(MAX_EDIT_ASSET_TOTAL_BYTES)}{" "}
          in total.
        </p>
        <label
          htmlFor={inputId}
          className="mt-3 inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-themed px-3 text-xs font-medium text-themed hover:bg-[var(--surface-secondary)]"
        >
          Choose multiple files
        </label>
        <input
          id={inputId}
          type="file"
          multiple
          accept={EDIT_ASSET_ACCEPT_ATTRIBUTE}
          className="sr-only"
          disabled={full}
          data-testid="clips-file-input"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            // Reset so picking the SAME file twice still fires a change event.
            e.target.value = "";
            void addFiles(picked);
          }}
        />
        {busy ? (
          <div className="mt-3 flex justify-center">
            <RippleLoader variant="inline" label="STARTING" size={18} />
          </div>
        ) : null}
      </div>
      ) : null}

      {error ? (
        <p
          data-testid="clips-handoff-error"
          className="rounded-lg px-3 py-2 text-xs text-[var(--color-danger)]"
          style={{ backgroundColor: tint("--color-danger", 12) }}
        >
          {error}
        </p>
      ) : null}

      {/* ── The list ─────────────────────────────────────────────────────── */}
      {rows.length > 0 ? (
        <ul className="flex flex-col gap-1.5" data-testid="clips-asset-list">
          {rows.map((row) => {
            const Icon = iconFor(row.kind);
            const uploading = row.progress !== null;
            return (
              <li
                key={row.id}
                data-testid="clips-asset-row"
                className="flex items-center gap-2.5 rounded-lg border border-themed px-2.5 py-2"
              >
                <Icon
                  className="h-4 w-4 shrink-0 text-[var(--link)]"
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-themed">
                    {row.filename}
                  </p>
                  <p className="text-[11px] text-themed-dim">
                    {labelFor(row.kind)} · {formatBytes(row.sizeBytes)}
                    {uploading ? ` · ${row.progress}%` : ""}
                  </p>
                  {uploading ? (
                    <div
                      className="mt-1 h-1 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: tint("--color-primary", 15) }}
                    >
                      <div
                        className="h-full rounded-full bg-[var(--color-primary)]"
                        style={{ width: `${row.progress ?? 0}%` }}
                        data-testid="clips-asset-progress"
                      />
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => void remove(row.id)}
                  disabled={uploading}
                  aria-label={`Remove ${row.filename}`}
                  data-testid="clips-asset-remove"
                  className="shrink-0 rounded-md p-1.5 text-themed-dim hover:text-[var(--color-danger)] disabled:opacity-40 dark:hover:text-[var(--color-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {rows.length > 0 ? (
        <p className="text-[11px] text-themed-dim" data-testid="clips-total-bytes">
          {rows.length} of {MAX_EDIT_ASSETS_PER_POST} files ·{" "}
          {formatBytes(storedBytes)} of {formatBytes(MAX_EDIT_ASSET_TOTAL_BYTES)} used
        </p>
      ) : null}

      {/* The send control. Hidden while the toggle is off, because with it off
          there is nothing to send: the files are the creator's own footage. */}
      {sendToEditor ? (
        children
      ) : (
        <p
          data-testid="clips-handoff-off-note"
          className="text-xs text-themed-dim"
        >
          Turn sending on to add footage and hand it to your editor. Anything
          already here stays on this post.
        </p>
      )}
    </div>
    </EditAssetCountContext.Provider>
  );
}
