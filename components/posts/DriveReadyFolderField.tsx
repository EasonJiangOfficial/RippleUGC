"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";

/**
 * READY-subfolder field for the Drive Auto-Post card (app/posts/create).
 *
 * A READY subfolder narrows importing to a subfolder of the folder already
 * linked above, leaving the linked folder free to hold works in progress.
 *
 * The field is only meaningful for Ultra (managed) creators, so it is offered
 * ONLY to them. Rendering rules (this component is caller-gated: the page
 * mounts it only in the connected branch):
 *
 *   NON-ULTRA
 *     A. No READY subfolder set (the normal case): render nothing. There is no
 *        non-Ultra use case for a READY subfolder.
 *     B. A READY subfolder is already set (legacy — the field used to be shown
 *        to everyone): a read-only summary plus a "Clear" escape hatch. No edit
 *        input. Rationale: resolveDriveImportFolderId returns
 *        `readyFolderId ?? folderId` for non-Ultra, so a stale READY silently
 *        narrows imports. Hiding it outright would leave such a user "Watching"
 *        with nothing importing and no way to discover or undo it; Clear is the
 *        minimum escape hatch. onClear persists `readyFolderId: null`.
 *
 *   ULTRA
 *     - READY set: a compact summary; "Change" reveals the pre-filled input.
 *     - READY unset: the input is forced open and can never be collapsed, with
 *       a paused-imports warning. Ultra fails closed
 *       (lib/drive/va-working-hours.ts): the linked folder is the raw inbox the
 *       importer must never touch, so with no READY subfolder there is nothing
 *       safe to import.
 *
 * Owner copy rules: no em/en dashes, and do not name the Ultra plan in the
 * non-Ultra (Clear) copy.
 */

export const READY_FIELD_LABEL_COPY = "READY subfolder of the folder above";

export const READY_FIELD_HELPER_COPY =
  "Imports pull only from this subfolder of the folder you linked above.";

export const READY_SET_REVEAL_COPY = "Change";

export const READY_CLEAR_COPY = "Clear";

export const READY_LEGACY_SUMMARY_PREFIX = "Only importing from subfolder:";

export const READY_CLEAR_HELPER_COPY =
  "This folder only imports from a READY subfolder set earlier. Clear it to import everything from the folder above again.";

/**
 * Rostered-creator only, shown when no READY subfolder is set. Explains that
 * imports are paused (the fail-closed state). Deliberately names no plan — it
 * never described a tier, and after spec Q17 there is no tier to name.
 */
export const READY_MANAGED_PAUSED_COPY =
  "Auto-import is paused. Videos in the folder above are not imported until you pick a READY subfolder below. This keeps the importer from posting unfinished footage by mistake.";

interface DriveReadyFolderFieldProps {
  /**
   * True when this creator is on the VA staff-fulfilment ROSTER, which is what
   * makes the importer fail closed without a READY subfolder.
   *
   * Was `isUltra` (a plan flag) until spec Q17 deleted that tier — the question
   * was always "is a VA editing this creator's footage?", which is membership.
   * See lib/va/managed-creator.ts.
   */
  isVaManaged: boolean;
  /** Persisted READY subfolder id from the saved watch config; null if unset. */
  readyFolderId: string | null;
  /** Persisted READY subfolder display name, if the save flow captured one. */
  readyFolderName: string | null;
  /** Editable buffer value (a Drive folder link or a bare folder id). Managed only. */
  value: string;
  /** Update the editable buffer (managed-creator input). */
  onChange: (value: string) => void;
  /** Persist `readyFolderId: null` (non-Ultra legacy escape hatch). */
  onClear: () => void;
  /** Disables the Clear control while the clearing PATCH is in flight. */
  clearing?: boolean;
}

function truncateFolderId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 16)}...` : id;
}

export function DriveReadyFolderField({
  isVaManaged,
  readyFolderId,
  readyFolderName,
  value,
  onChange,
  onClear,
  clearing = false,
}: DriveReadyFolderFieldProps) {
  const [showInput, setShowInput] = useState(false);

  const readyIsSet = readyFolderId !== null && readyFolderId.length > 0;
  const summary =
    readyFolderName && readyFolderName.length > 0
      ? readyFolderName
      : readyFolderId
        ? truncateFolderId(readyFolderId)
        : "";

  // ── Unmanaged creator ──────────────────────────────────────────────────────
  if (!isVaManaged) {
    // Case A: nothing set, no unmanaged use case — do not render the field.
    if (!readyIsSet) return null;

    // Case B: legacy value present — read-only summary + Clear escape hatch.
    return (
      <div className="space-y-1.5" data-testid="drive-ready-folder-field">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-themed-dim truncate">
            {READY_LEGACY_SUMMARY_PREFIX}{" "}
            <span className="font-medium text-themed-muted">{summary}</span>
          </span>
          <button
            type="button"
            onClick={onClear}
            disabled={clearing}
            className="flex-shrink-0 text-[11px] font-medium text-[var(--color-primary)] hover:text-[var(--color-primary-hover)] transition-colors disabled:opacity-50"
          >
            {READY_CLEAR_COPY}
          </button>
        </div>
        <span className="block text-[11px] text-themed-dim">
          {READY_CLEAR_HELPER_COPY}
        </span>
      </div>
    );
  }

  // ── Ultra ────────────────────────────────────────────────────────────────────
  // No READY subfolder ⇒ imports paused (fail-closed). The input must stay
  // visible in that state and can never be collapsed away.
  const forced = !readyIsSet;
  const inputVisible = forced || showInput;

  return (
    <div className="space-y-2" data-testid="drive-ready-folder-field">
      {forced && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]"
        >
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          <p>{READY_MANAGED_PAUSED_COPY}</p>
        </div>
      )}

      {!inputVisible && readyIsSet && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-themed-dim truncate">
            READY subfolder:{" "}
            <span className="font-medium text-themed-muted">{summary}</span>
          </span>
          <button
            type="button"
            onClick={() => setShowInput(true)}
            className="flex-shrink-0 text-[11px] font-medium text-[var(--color-primary)] hover:text-[var(--color-primary-hover)] transition-colors"
          >
            {READY_SET_REVEAL_COPY}
          </button>
        </div>
      )}

      {inputVisible && (
        <label className="block">
          <span className="text-xs text-themed-dim">{READY_FIELD_LABEL_COPY}</span>
          <input
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="https://drive.google.com/drive/folders/..."
            className="mt-1 w-full bg-black/5 dark:bg-white/5 border border-themed rounded-lg px-3 py-2 text-themed text-xs focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] transition-all"
          />
          <span className="mt-1 block text-[11px] text-themed-dim">
            {READY_FIELD_HELPER_COPY}
          </span>
        </label>
      )}
    </div>
  );
}
