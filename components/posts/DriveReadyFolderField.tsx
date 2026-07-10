"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";

/**
 * READY-subfolder field for the Drive Auto-Post card (app/posts/create).
 *
 * The linked Drive folder is imported as-is by default. Pointing READY at a
 * subfolder narrows importing to just that subfolder, leaving the linked
 * folder free to hold works in progress. This field is that opt-in.
 *
 * Visibility rules (a bare input under an already-linked folder confused
 * owners, so it is hidden once a folder is connected):
 *   1. Not connected: this component is not rendered (the caller handles it).
 *   2. Connected + READY set: a compact read-only summary; "Change" reveals
 *      the pre-filled input.
 *   3. Connected + READY unset + NOT Ultra: a quiet line, "Set a READY
 *      subfolder" reveals the input. Blank is a valid, working state.
 *   4. Connected + READY unset + IS Ultra: the input is forced open and can
 *      never be collapsed, with a paused-imports warning. Ultra fails closed:
 *      the linked folder is the raw inbox the importer must never touch, so
 *      with no READY subfolder set there is nothing safe to import.
 *
 * Owner copy rules: no em/en dashes, and do not name the Ultra plan in the
 * non-Ultra copy.
 */

export const READY_FIELD_LABEL_COPY =
  "READY subfolder of the folder above (optional)";

export const READY_FIELD_HELPER_COPY =
  "Imports only from this subfolder of the folder you linked above. Leave blank to import everything from that folder.";

export const READY_UNSET_HINT_COPY = "Importing from the folder above.";

export const READY_SET_REVEAL_COPY = "Change";

export const READY_UNSET_REVEAL_COPY = "Set a READY subfolder";

/**
 * Ultra-only, shown when no READY subfolder is set. May explain that imports
 * are paused (the fail-closed state). Deliberately does not name the plan.
 */
export const READY_ULTRA_PAUSED_COPY =
  "Auto-import is paused. Videos in the folder above are not imported until you pick a READY subfolder below. This keeps the importer from posting unfinished footage by mistake.";

interface DriveReadyFolderFieldProps {
  /** True when the current plan fails closed without a READY subfolder. */
  isUltra: boolean;
  /** Persisted READY subfolder id from the saved watch config; null if unset. */
  readyFolderId: string | null;
  /** Persisted READY subfolder display name, if the save flow captured one. */
  readyFolderName: string | null;
  /** Editable buffer value (a Drive folder link or a bare folder id). */
  value: string;
  /** Update the editable buffer. */
  onChange: (value: string) => void;
}

function truncateFolderId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 16)}...` : id;
}

export function DriveReadyFolderField({
  isUltra,
  readyFolderId,
  readyFolderName,
  value,
  onChange,
}: DriveReadyFolderFieldProps) {
  const [showInput, setShowInput] = useState(false);

  const readyIsSet = readyFolderId !== null && readyFolderId.length > 0;
  // Ultra with no READY subfolder fails closed (imports paused). The input
  // must stay visible in that state and can never be collapsed away.
  const forced = isUltra && !readyIsSet;
  const inputVisible = forced || showInput;

  const summary =
    readyFolderName && readyFolderName.length > 0
      ? readyFolderName
      : readyFolderId
        ? truncateFolderId(readyFolderId)
        : "";

  return (
    <div className="space-y-2" data-testid="drive-ready-folder-field">
      {forced && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-300"
        >
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          <p>{READY_ULTRA_PAUSED_COPY}</p>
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
            className="flex-shrink-0 text-[11px] font-medium text-blue-500 hover:text-blue-400 transition-colors"
          >
            {READY_SET_REVEAL_COPY}
          </button>
        </div>
      )}

      {!inputVisible && !readyIsSet && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-themed-dim">{READY_UNSET_HINT_COPY}</span>
          <button
            type="button"
            onClick={() => setShowInput(true)}
            className="flex-shrink-0 text-[11px] font-medium text-blue-500 hover:text-blue-400 transition-colors"
          >
            {READY_UNSET_REVEAL_COPY}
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
            className="mt-1 w-full bg-black/5 dark:bg-white/5 border border-themed rounded-lg px-3 py-2 text-themed text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all"
          />
          <span className="mt-1 block text-[11px] text-themed-dim">
            {READY_FIELD_HELPER_COPY}
          </span>
        </label>
      )}
    </div>
  );
}
