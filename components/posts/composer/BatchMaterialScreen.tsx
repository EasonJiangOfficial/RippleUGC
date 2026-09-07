"use client";

/**
 * BatchMaterialScreen — SCREEN ① OF THE BULK PLAN FLOW, AND THE DECISION THAT
 * SHAPES EVERY SCREEN AFTER IT.
 *
 * ═══ WHY THE TOGGLE MOVED HERE ════════════════════════════════════════════
 * Owner, 2026-08-12, verbatim: *"also wheres the auto editing toggle? The flow
 * should be different if the auto editing is on"*.
 *
 * They could not find it because it was not a toggle and it was not on this
 * screen: it was a PER-ROW "Send to an editor" checkbox on screen ②, taken
 * AFTER the creator had already committed to "one file = one video". That
 * ordering is the actual defect. The editor decision determines what the
 * uploader accepts, whether an organiser exists at all, and whether the
 * reference link is required — so it cannot be taken after the things it
 * determines.
 *
 *   AUTO-EDIT ON   → upload MATERIAL (images, sound, video) → organise it into
 *                    videos → reference + brief → schedule.
 *   AUTO-EDIT OFF  → unchanged: each file is its own video, exactly as the
 *                    single-post flow repeated. No organiser, no reference.
 *
 * ═══ THE OFF PATH IS THE OLD SCREEN, NOT A COPY OF IT ═════════════════════
 * `BatchSourceScreen` is rendered verbatim below — same markup, same testids,
 * same Drive peer. `BatchPostPanel` shares that component, so re-implementing
 * it here to add a toggle it does not want would have forked the one staging
 * screen both bulk flows use.
 *
 * ═══ AND THE ON PATH USES THE EXISTING INGREDIENT UPLOADER ════════════════
 * `stageIngredientFiles` — the same presign → PUT → server-minted-key handshake
 * the single-post editor handoff uses, against the same `accept` allowlist
 * (`INGREDIENT_ACCEPT_ATTRIBUTE`). There is no second uploader here and there
 * must never be one: the point of that module's docblock is that a third copy
 * is how one of them quietly stops sending the caps.
 *
 * ⚠️ MATERIAL GOES UP AT STAGING TIME, NOT AT RUN TIME. That is the one real
 * difference from the OFF path (where files are uploaded during the run). It
 * has to be: the organiser assigns material by its STORAGE KEY, and a key only
 * exists once the object does. It also means the run has nothing to upload, so
 * a big batch is not re-transferred when a row fails.
 */
import { useRef } from "react";
import Link from "next/link";
import {
  Film,
  Image as ImageIcon,
  Music,
  Scissors,
  UploadCloud,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  BatchSourceScreen,
  type StagedItem,
} from "@/components/posts/composer/BatchSourceScreen";
import { AutoEditGateNoticeBody } from "@/components/discord/AutoEditGateNotice";
import type { AutoEditGatePayload } from "@/components/discord/useAutoEditGate";
import {
  INGREDIENT_ACCEPT_ATTRIBUTE,
  formatBytes,
  type IngredientKind,
} from "@/lib/editor/ingredients";
import { EDITOR_DELIVERY_PROMISE } from "@/lib/editor/windows";
import {
  MAX_BATCH_ITEMS,
  type BatchEditUnavailable,
  type BatchSource,
} from "@/lib/planner/batch-plan";
// The ONE place a plan refusal turns into a reachable route — so this screen
// cannot disagree with the composer or the planner about where "upgrade" goes.
import { planRefusalAction } from "@/lib/plan/refusal-action";
import type { StagedMaterial } from "@/lib/planner/material-groups";

/** Three kinds, three glyphs. Local because the map needs `lucide`, and
 *  `lib/editor/ingredients.ts` is deliberately React-free. */
const KIND_ICON: Record<IngredientKind, typeof ImageIcon> = {
  IMAGE: ImageIcon,
  VIDEO: Film,
  AUDIO: Music,
};

const KIND_LABEL: Record<IngredientKind, string> = {
  IMAGE: "Image",
  VIDEO: "Clip",
  AUDIO: "Sound",
};

export interface BatchMaterialScreenProps {
  /** "Have editors cut these for me" — owned by the panel. */
  readonly autoEdit: boolean;
  readonly onAutoEdit: (next: boolean) => void;
  /**
   * `false` DISABLES the toggle and pins the flow to OFF — an ineligible plan
   * or an unknown gate. The creator can still batch-plan; they just cannot buy
   * an editor.
   *
   * ⛔ DISCORD IS NOT ONE OF THE REASONS ANY MORE (owner, 2026-08-29: *"auto
   * editing shoudlnt need discord connection"*, superseding 2026-08-14). An
   * unlinked creator gets `editOffered: true` and a live toggle.
   *
   * ⚠️ IT USED TO HIDE THE TOGGLE, and the old reasoning is kept because it is
   * exactly what the owner overruled: *"offering a control we would have to
   * refuse is worse than none"*. Owner, 2026-08-15: greyed out, with the reason
   * and an upgrade path, and still skippable. A hidden control teaches nobody
   * that the feature exists.
   */
  readonly editOffered: boolean;
  /**
   * WHY it is disabled, when the reason is the offer itself. `null` when the
   * toggle is live.
   */
  readonly editUnavailable: BatchEditUnavailable | null;
  /**
   * The OPTIONAL join nudge, or `null`. Renders the SHARED notice above the
   * toggle. ⛔ It disables nothing and refuses nothing — see the `editOffered`
   * note and lib/discord/auto-edit-gate.ts.
   */
  readonly autoEditGate: AutoEditGatePayload | null;

  // ── ON: raw material ────────────────────────────────────────────────────
  readonly material: readonly StagedMaterial[];
  readonly onPickMaterial: (files: FileList) => void;
  readonly onRemoveMaterial: (storagePath: string) => void;
  readonly uploading: boolean;
  readonly uploadError: string | null;

  // ── OFF: the unchanged staging screen ──────────────────────────────────
  readonly source: BatchSource;
  readonly onSource: (s: BatchSource) => void;
  readonly items: readonly StagedItem[];
  readonly onAddFiles: (f: FileList | null) => void;
  readonly onRemoveItem: (ref: string) => void;
  readonly folderUrl: string;
  readonly onFolderUrl: (v: string) => void;
  readonly scanning: boolean;
  readonly scanError: string;
  readonly onScan: () => void;
  /** Opens the real Drive watcher. Forwarded to `BatchSourceScreen`. */
  readonly onOpenDriveAutoPost?: () => void;

  readonly onNext: () => void;
}

export function BatchMaterialScreen({
  autoEdit,
  onAutoEdit,
  editOffered,
  editUnavailable,
  autoEditGate,
  material,
  onPickMaterial,
  onRemoveMaterial,
  uploading,
  uploadError,
  source,
  onSource,
  items,
  onAddFiles,
  onRemoveItem,
  folderUrl,
  onFolderUrl,
  scanning,
  scanError,
  onScan,
  onOpenDriveAutoPost,
  onNext,
}: BatchMaterialScreenProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const full = material.length >= MAX_BATCH_ITEMS;
  // `GATE_UNKNOWN` is a fetch in flight, not an entitlement — it earns no
  // upgrade link, and `planRefusalAction` returns null for it on its own.
  const upgrade = editUnavailable
    ? planRefusalAction({ upgradeRequired: editUnavailable.upgradeRequired })
    : null;

  return (
    <div className="space-y-5">
      {/* ── ① THE DECISION, FIRST AND EXPLAINED ─────────────────────────
          Not a checkbox with a three-word label: it changes the next two
          screens, so both branches say what they lead to. A creator who
          cannot see what a control does cannot be said to have chosen. */}
      {autoEditGate !== null && (
        <AutoEditGateNoticeBody gate={autoEditGate} className="rounded-xl" />
      )}

      {/* ⚠️ RENDERED ALWAYS SINCE 2026-08-15. It used to be `{editOffered && …}`,
          so a creator whose plan has no editing saw NO toggle, NO reason and NO
          way to upgrade — the surface that broke the owner's ruling worst:
          *"make sure lite auto-editing in any of the flows is greyed out and
          shows that they need to upgrade and allows them to skip it"*.
          DISABLED and unchecked instead, with the reason printed under it (from
          `BatchEditUnavailable.detail` — one blocked-reason system, not copy
          invented here) and a plan link. The batch itself is untouched: with the
          toggle off every file is still its own planner row, so Continue works
          exactly as before. */}
      <div
        data-testid="batch-auto-edit-block"
        className="rounded-xl border border-themed p-4"
      >
        <label
          className={`flex items-start gap-3 ${
            editOffered ? "cursor-pointer" : "cursor-not-allowed"
          }`}
        >
            <input
              type="checkbox"
              disabled={!editOffered}
              // Unchecked whenever it is refused: a ticked-but-dead box reads as
              // "this is on" for a job that can never be sent. The panel's own
              // effect already forces `autoEdit` false in this state; this is
              // the render-side half of the same rule.
              checked={editOffered && autoEdit}
              onChange={(e) => onAutoEdit(e.target.checked)}
              data-testid="batch-auto-edit-toggle"
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            />
            <span className="min-w-0">
              {/* `items-start` + the nudge, NOT `items-center`: at 390px this
                  label wraps to two lines and a vertically centred icon lands
                  beside the SECOND one, reading as a stray glyph. */}
              <span className="flex items-start gap-1.5 text-body-sm font-medium text-themed">
                <Scissors className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                Have editors cut these videos for me
              </span>
              <span className="mt-1 block text-control text-themed-muted">
                Turn this on to upload raw material (clips, photos and sound)
                and sort it into videos. Ripple&apos;s editors cut each video
                from the material you assign to it.
              </span>
              <span className="mt-1 block text-control text-themed-dim">
                {EDITOR_DELIVERY_PROMISE}
              </span>
              {/* A toggle whose OFF state is unexplained reads as broken, and
                  this one's off state is a genuinely different product. */}
              {!autoEdit && (
                <span
                  data-testid="batch-auto-edit-off-note"
                  className="mt-1 block text-control text-themed-dim"
                >
                  Left off, each video you upload becomes its own planner row
                  and no editor is involved.
                </span>
              )}
            </span>
        </label>

        {/* WHY IT IS GREYED OUT, AT THE CONTROL THAT IS GREYED OUT — on the
            page, never in a tooltip (a hover explanation does not exist on a
            phone). OUTSIDE the `<label>` so the plan link is a real link and
            not a click the label swallows. */}
        {!editOffered && editUnavailable && (
          <div
            data-testid="batch-auto-edit-locked"
            className="mt-3 border-t border-themed pt-3"
          >
            <p className="text-control text-themed-muted">
              {editUnavailable.detail}
            </p>
            {upgrade && (
              <Link
                href={upgrade.href}
                data-testid="batch-auto-edit-upgrade"
                className="mt-1.5 inline-block text-control font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
              >
                {upgrade.label}
              </Link>
            )}
          </div>
        )}
      </div>

      {/* ── ② WHAT THE TOGGLE CHANGED ──────────────────────────────────── */}
      {autoEdit ? (
        <div className="space-y-4" data-testid="batch-material-upload">
          <div>
            <h2 className="text-base font-semibold text-themed">
              Upload your material
            </h2>
            <p className="mt-1 text-body-sm text-themed-muted">
              Everything you shot: clips, photos and sound. It does not matter
              how unorganised it is. You sort it into videos on the next screen.
            </p>
          </div>

          {material.length > 0 && (
            <ul className="max-h-72 divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-themed">
              {material.map((m) => {
                const Icon = KIND_ICON[m.kind] ?? Film;
                return (
                  <li
                    key={m.storagePath}
                    className="flex items-center gap-3 px-3 py-2.5"
                  >
                    <Icon
                      className="h-4 w-4 shrink-0 text-[var(--color-primary)]"
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate text-control text-themed">
                      {m.filename}
                    </span>
                    <span className="shrink-0 text-mono-data text-themed-dim">
                      {KIND_LABEL[m.kind] ?? "File"} · {formatBytes(m.sizeBytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveMaterial(m.storagePath)}
                      aria-label={`Remove ${m.filename}`}
                      className="rounded-md p-1 text-themed-dim transition-colors hover:bg-black/5 hover:text-[var(--color-danger)] dark:hover:bg-white/10"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {uploading && (
            <div className="flex items-center gap-2 rounded-xl border border-themed px-4 py-3 text-body-sm text-themed">
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label="Uploading"
                size={14}
              />
              Uploading your material…
            </div>
          )}

          {!full && (
            <>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept={INGREDIENT_ACCEPT_ATTRIBUTE}
                aria-label="Add images, clips or sound effects"
                data-testid="batch-material-input"
                className="hidden"
                onChange={(e) => {
                  const files = e.target.files;
                  if (files && files.length > 0) onPickMaterial(files);
                  // Lets the creator re-pick a file they just removed. See the
                  // live-FileList note in BatchPlanPanel: the handler above must
                  // have snapshotted before this line runs.
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => inputRef.current?.click()}
                className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-[color-mix(in_srgb,var(--color-primary)_4%,transparent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <UploadCloud className="h-7 w-7 text-themed-dim" aria-hidden />
                <span className="text-body-sm font-medium text-themed">
                  {material.length > 0
                    ? "Add more material"
                    : "Add images, clips or sound"}
                </span>
                <span className="text-control text-themed-dim">
                  Photos, video clips and sound effects, up to{" "}
                  {MAX_BATCH_ITEMS} files
                </span>
              </button>
            </>
          )}

          {full && (
            <p className="text-control text-themed-dim">
              That&apos;s the maximum of {MAX_BATCH_ITEMS} files. Remove one to
              swap it out.
            </p>
          )}

          {uploadError && (
            <p role="alert" className="text-control text-[var(--color-danger)]">
              {uploadError}
            </p>
          )}

          <div className="flex items-center justify-between gap-3">
            <span className="text-control text-themed-dim">
              {material.length === 0
                ? "Nothing uploaded yet."
                : `${material.length} file${
                    material.length === 1 ? "" : "s"
                  } uploaded.`}
            </span>
            <Button
              onClick={onNext}
              disabled={material.length === 0 || uploading}
              data-batch-continue=""
            >
              Organise into videos
            </Button>
          </div>
        </div>
      ) : (
        <BatchSourceScreen
          // "clips", NOT "videos". BatchSourceScreen's own docblock draws the
          // line this heading has to respect: the PLAN flow takes raw clips,
          // the POST flow takes finished cuts ("Upload your finished videos",
          // BatchPostPanel). Calling this one "videos" made the two flows read
          // as the same thing at the step where the creator picks between them.
          heading="Upload your clips"
          subtitle="Each one becomes its own planner row. Drop in everything you want scheduled."
          source={source}
          onSource={onSource}
          items={items}
          onAddFiles={onAddFiles}
          onRemove={onRemoveItem}
          folderUrl={folderUrl}
          onFolderUrl={onFolderUrl}
          scanning={scanning}
          scanError={scanError}
          onScan={onScan}
          blocked={null}
          onOpenDriveAutoPost={onOpenDriveAutoPost}
          onNext={onNext}
        />
      )}
    </div>
  );
}
