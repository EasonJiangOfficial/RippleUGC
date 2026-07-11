/**
 * Shared Drive watch-folder validation helpers.
 *
 * Extracted verbatim from app/api/campaigns/[id]/drive-watch/route.ts so the
 * creator route AND the editor/admin route
 * (app/api/editor/creators/[creatorId]/drive-watch/route.ts) enforce the SAME
 * folder-destination invariants:
 *   - verifyDriveFolders  — resolve ids against Drive (fail-open on transient),
 *   - checkReadyFolderDistinct — READY must never alias main/raw,
 *   - DRIVE_FOLDER_ID / FOLDER_NAME — charset + blank-name pins (#780),
 *   - isDrivePermissionDenied / isRecordNotFoundError — error classifiers.
 *
 * The campaign route's behavior must stay byte-identical after this move — the
 * full existing drive-watch suite is the proof.
 */
import {
  getValidDriveAccessToken,
  DriveNotConnectedError,
} from "@/lib/drive/access-token";
import {
  getDriveFileMetadata,
  DRIVE_FOLDER_MIME,
} from "@/lib/drive/folder-metadata";
import { z } from "zod";

/** One Drive folder id to verify against Drive before it is persisted. */
export interface DriveFolderCheck {
  readonly field: "folderId" | "rawFolderId" | "readyFolderId";
  readonly id: string;
}

export type FolderFieldError = { readonly code: string; readonly message: string };

export type DriveFolderVerification =
  | {
      readonly ok: true;
      readonly warning: string | null;
      // True ONLY when a real credential was resolved AND every checked id was
      // successfully resolved against Drive (no fail-open). The credential-swap
      // TOCTOU guard on the final write (#SEC-5) keys off this: a fail-open save
      // validated nothing, so there is no account-A-vs-account-B mismatch to
      // guard against.
      readonly verified: boolean;
    }
  | {
      readonly ok: false;
      readonly fieldErrors: Readonly<Record<string, FolderFieldError>>;
    };

/**
 * A DEFINITIVE Google Drive "permission denied" (HTTP 403). Structural check so
 * this route needn't import axios. A 403 means the connected Google account
 * genuinely cannot access the folder — it will NEVER be able to import from it —
 * so it is a TERMINAL validation error (like a 404), NOT a transient outage.
 * Every OTHER thrown status (401 token-expired, 5xx, network) stays fail-open.
 */
export function isDrivePermissionDenied(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "response" in err &&
    (err as { response?: { status?: number } }).response?.status === 403
  );
}

/** Prisma "record not found" (P2025) — the credential-swap guard's 0-row miss. */
export function isRecordNotFoundError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2025"
  );
}

/**
 * Save-time verification for the ULTRA rawFolderId/readyFolderId ids (#712 LOW).
 *
 * A typo'd id used to persist silently and only fail much later at poll time in
 * the worker. Here we resolve each provided id against Drive metadata and reject
 * anything that is not an accessible FOLDER.
 *
 * FAIL-OPEN ON THE SAVE (deliberate — documented so it is not mistaken for a
 * bug): an admin must NEVER be hard-blocked from saving config by a transient
 * Drive outage or a not-yet-connected Drive. So when the credential is missing
 * (`credentialFolderRowId` null, or Drive not connected) OR Drive itself is
 * unreachable (network / 5xx / 401), we return `ok:true` with a `warning` the
 * caller surfaces, and the save proceeds. A DEFINITIVE Drive answer —
 * 404 / trashed / non-folder mimeType / 403 permission-denied (#SEC-3) —
 * produces a hard per-field error (422).
 *
 * 403 IS TERMINAL, 401 IS NOT: a 403 means the connected Google account is not
 * allowed to see the folder (it will never import), so it is rejected like a
 * 404. A 401 (token expired) is a transient credential problem — it stays
 * fail-open, same as a 5xx / network error.
 *
 * `credentialFolderRowId` is the existing DriveWatchFolder row id that holds the
 * Google credentials (null when no row exists yet — Drive never connected).
 */
export async function verifyDriveFolders(
  credentialFolderRowId: string | null,
  checks: readonly DriveFolderCheck[],
): Promise<DriveFolderVerification> {
  if (checks.length === 0) return { ok: true, warning: null, verified: false };

  if (!credentialFolderRowId) {
    return {
      ok: true,
      warning:
        "Drive folder ids were saved WITHOUT verification: Google Drive is not connected for this campaign yet.",
      verified: false,
    };
  }

  let accessToken: string;
  try {
    accessToken = await getValidDriveAccessToken(credentialFolderRowId);
  } catch (err) {
    // Missing credential or a failed refresh → fail open on the save.
    const reason =
      err instanceof DriveNotConnectedError
        ? "Google Drive is not connected"
        : "Google Drive is unavailable";
    return {
      ok: true,
      warning: `Drive folder ids were saved WITHOUT verification: ${reason}.`,
      verified: false,
    };
  }

  const fieldErrors: Record<string, FolderFieldError> = {};
  try {
    for (const { field, id } of checks) {
      let meta;
      try {
        meta = await getDriveFileMetadata(accessToken, id);
      } catch (err) {
        // #SEC-3: a DEFINITIVE 403 is a terminal field error (the account
        // cannot access this folder). Every OTHER throw (401 / 5xx / network)
        // is transient/ambiguous → rethrow to the outer fail-open catch.
        if (isDrivePermissionDenied(err)) {
          fieldErrors[field] = {
            code: "PERMISSION_DENIED",
            message:
              "Your connected Google account cannot access this Drive folder. Check that it is shared with the connected account.",
          };
          continue;
        }
        throw err;
      }
      if (!meta || meta.trashed) {
        fieldErrors[field] = {
          code: "NOT_FOUND",
          message: "No accessible Google Drive folder has this id.",
        };
      } else if (meta.mimeType !== DRIVE_FOLDER_MIME) {
        fieldErrors[field] = {
          code: "NOT_A_FOLDER",
          message: `This Drive id is a "${meta.mimeType}", not a folder.`,
        };
      }
    }
  } catch {
    // Transient Drive failure mid-check → fail open rather than half-block.
    return {
      ok: true,
      warning:
        "Drive folder ids were saved WITHOUT full verification: Google Drive is unavailable.",
      verified: false,
    };
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, warning: null, verified: true };
}

/**
 * R2 (raw-guard write-time): the READY import folder must NEVER alias the main
 * (`folderId`) or RAW (`rawFolderId`) folder. Importing the main folder risks
 * publishing unedited footage, and the RAW inbox is the one folder the importer
 * must never touch. Validated on the EFFECTIVE post-merge values (see the POST
 * / PATCH handlers) so a PATCH that sets ONLY readyFolderId to the already-
 * stored folderId is still rejected — the body-only-validation hole. Returns a
 * field error to surface (422), or null when the config is safe.
 */
export function checkReadyFolderDistinct(effective: {
  folderId: string;
  rawFolderId: string | null;
  readyFolderId: string | null;
}): FolderFieldError | null {
  const { folderId, rawFolderId, readyFolderId } = effective;
  if (readyFolderId === null) return null;
  if (readyFolderId === folderId) {
    return {
      code: "READY_ALIASES_MAIN",
      message:
        "The READY folder must be different from the main folder — importing from the main folder risks publishing unedited footage.",
    };
  }
  if (rawFolderId !== null && readyFolderId === rawFolderId) {
    return {
      code: "READY_ALIASES_RAW",
      message:
        "The READY folder must be different from the RAW folder — the RAW inbox holds unedited uploads that must never be imported.",
    };
  }
  return null;
}

// Google Drive file/folder ids are URL-safe base64-ish tokens: letters,
// digits, `-` and `_` only. Pinning the charset stops anything else (spaces,
// quotes, `'`/`)`) from being interpolated into the Drive `q=` list query.
export const DRIVE_FOLDER_ID = z
  .string()
  .min(1)
  .regex(/^[a-zA-Z0-9_-]+$/, "Invalid Drive folder id");

// A folder DISPLAY NAME must not be blank/whitespace-only in practice — a
// name of "   " would pass a bare `z.string().min(1)` (length 1) while still
// rendering as an unidentifiable blank in the UI/alerts. Same charset is NOT
// pinned here (display names are never interpolated into a Drive query), only
// the "must contain a non-whitespace character" invariant.
export const FOLDER_NAME = z
  .string()
  .min(1)
  .refine((s) => s.trim().length > 0, { message: "Folder name cannot be blank" });
