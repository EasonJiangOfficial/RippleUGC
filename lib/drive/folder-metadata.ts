/**
 * Read-only Google Drive folder-metadata helper.
 *
 * WHY THIS EXISTS: the drive-watch config's ULTRA rawFolderId/readyFolderId
 * were persisted verbatim, so a typo'd id (or a *file* id pasted where a folder
 * id belongs) only surfaced later — at poll time in the worker — with no
 * feedback to whoever saved it (#712 LOW). The drive-watch write route uses this
 * to resolve a saved id against Drive at SAVE time and decide whether it points
 * at a real, accessible FOLDER.
 *
 * Auth is NOT reimplemented here: callers pass a plaintext access token that
 * they already obtained via `lib/drive/access-token.ts`
 * (`getValidDriveAccessToken`) — the single source of truth for Drive tokens.
 */
import axios from "axios";

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";

/** The mimeType Google Drive reports for a folder. */
export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";

export interface DriveFileMetadata {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly trashed: boolean;
}

/**
 * Fetch a Drive file/folder's metadata by id.
 *
 * Returns `null` when Drive gives a DEFINITIVE "this id does not exist / is not
 * accessible" answer (HTTP 404) — i.e. a bad id that should be rejected.
 *
 * THROWS for every other failure (network error, 5xx, 401 token-expired), so
 * the caller can tell a "definitely bad id" apart from "couldn't check right
 * now" and fail open on the latter. `supportsAllDrives` mirrors the sibling
 * `app/api/drive/folders` listing so Shared-Drive ids resolve too.
 */
export async function getDriveFileMetadata(
  accessToken: string,
  fileId: string,
): Promise<DriveFileMetadata | null> {
  try {
    const res = await axios.get<DriveFileMetadata>(
      `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`,
      {
        params: {
          fields: "id,name,mimeType,trashed",
          supportsAllDrives: true,
        },
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    return res.data;
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) return null;
    throw err;
  }
}
