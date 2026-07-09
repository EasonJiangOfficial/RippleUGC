/**
 * Structurally collision-proof storage-path generation for the drive-watch
 * worker's Video imports (Inc 8, re-gate #2 finding 3).
 *
 * WHY: the worker uploads to S3 with an unconditional PutObject BEFORE
 * `prisma.video.create` runs. The old key shape —
 * `${userId}/${Date.now()}-${fileName}` — could collide (two same-named files
 * imported in the same millisecond, or a clock replay), and because the upload
 * precedes the DB insert, the EXISTING Video's object was OVERWRITTEN before
 * the `Video.storagePath @unique` P2002 ever fired. No P2002 handling can fix
 * that ordering — the key itself must be unique BY CONSTRUCTION.
 *
 * `randomUUID()` (122 random bits per RFC 4122 v4) makes two identical calls —
 * same user, same filename, same millisecond — emit distinct keys, so
 * overwriting an existing Video's object is impossible by construction. The
 * millisecond prefix is kept purely for operator-friendly key ordering.
 *
 * The raw Drive filename is preserved in the key (extension detection via
 * ensureVideoStoragePath; `getPublicUrl` percent-encodes segments at URL time)
 * and the generated path is stored verbatim on Video.storagePath — so every
 * existing delete/rollback path (rollbackDriveSlotFill, the duplicate-upload
 * cleanup) keeps working: they delete by the stored path.
 *
 * The two Drive API ROUTES don't need this: they key by a fresh cuid2
 * (`${userId}/${videoId}.${ext}` in app/api/videos/from-drive and
 * from-drive-batch), which is already structurally unique.
 */
import { randomUUID } from "node:crypto";
import { ensureVideoStoragePath } from "@/lib/storage";

/**
 * Build the S3 key for a drive-watch Video import:
 * `<userId>/<ms>-<uuid>-<fileName>` (+ a video extension when the filename
 * lacks one). Guaranteed unique per call — never overwrites an existing key.
 */
export function buildDriveImportStoragePath(
  userId: string,
  fileName: string,
  mimeType: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  return ensureVideoStoragePath(
    `${userId}/${nowMs}-${randomUUID()}-${fileName}`,
    mimeType,
  );
}
