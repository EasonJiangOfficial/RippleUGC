/**
 * THE ONE SUBMIT CONTRACT for `POST /api/editing/requests`.
 *
 * ⚠️ WHY THIS FILE EXISTS. The page unit and the API unit were built in
 * parallel against a stubbed contract and shipped two incompatible ones: the
 * client posted `{ referenceUrl, notes, videoIds, clientKey }` while the route
 * parsed `{ referenceVideoId, storagePaths, autoEdit, ... }`. Every send 400'd
 * with `NO_REFERENCE_VIDEO` for a reference the creator had already attached.
 * The schema below is now the SINGLE declaration: the route parses with it and
 * the client derives its argument type from it, so a field can no longer drift
 * on one side only - it stops compiling.
 *
 * Pure zod. No prisma, no next-auth, no storage SDK, so it is safe in a client
 * bundle.
 *
 * ==== WHY `videoIds` AND NOT `storagePaths` ================================
 * Main has exactly ONE client uploader, `uploadVideoFile`
 * (lib/upload/video-upload.ts), and it returns a `Video` row id. The API unit's
 * second handshake (`POST /api/editing/requests/upload-url` + an
 * `edit-requests/{userId}/` S3 prefix + a `HeadObject` re-verify) was a PARALLEL
 * upload system for the same job, and it is deleted with this change. A `Video`
 * row proves ownership with `userId` in the `where` clause, which is a stronger
 * guarantee than a path-prefix string test, and it carries the filename, MIME
 * and byte count the asset rows need already re-derived at upload time.
 */
import { z } from "zod";
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editing/ingredients";

export { MAX_INGREDIENTS_PER_REQUEST };

/** Browser-minted submit key, so a double-click raises one job. */
export const EDIT_REQUEST_CLIENT_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;

export const editRequestSubmitSchema = z.object({
  /**
   * A pasted link to what the editor should aim for. The server resolves it to
   * a library row when it can and falls back to storing the URL itself, so a
   * scrape outage can never block a send.
   */
  referenceUrl: z.string().trim().min(1).max(2048),
  /** The creator's brief. */
  notes: z.string().max(5000).nullish(),
  title: z.string().max(300).nullish(),
  caption: z.string().max(5000).nullish(),
  /** Scopes which org's assigned editor is resolved. Re-proven server-side. */
  campaignId: z.string().max(255).nullish(),
  /** The planner row this was raised from. Re-proven server-side. */
  scheduledPostId: z.string().max(255).nullish(),
  /**
   * `Video` row ids from `uploadVideoFile`. At least one: an editor with no
   * material has nothing to cut from.
   */
  videoIds: z
    .array(z.string().trim().min(1).max(255))
    .min(1)
    .max(MAX_INGREDIENTS_PER_REQUEST),
  clientKey: z
    .string()
    .trim()
    .min(8)
    .max(128)
    .regex(EDIT_REQUEST_CLIENT_KEY_PATTERN)
    .optional(),
});

/** What a caller SENDS. The client's send function takes exactly this. */
export type EditRequestSubmitBody = z.input<typeof editRequestSubmitSchema>;
/** What the route READS after parsing. */
export type EditRequestSubmitParsed = z.output<typeof editRequestSubmitSchema>;
