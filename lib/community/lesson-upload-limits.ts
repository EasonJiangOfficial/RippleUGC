/**
 * Course-lesson attachment limits and key ownership, in ONE place.
 *
 * There are now two ways for a leader's browser to get bytes into a lesson's
 * prefix — `POST .../lessons/[id]/upload-url` (single PUT, small files) and
 * `POST .../lessons/[id]/multipart/create` (concurrent multipart, large files)
 * — plus a sign/complete/abort trio hanging off the second. Every one of them
 * is equally reachable by any leader-authenticated client, so every one must
 * enforce the SAME cap against the SAME constant. An alternate upload route
 * with a laxer cap is an abuse hole, not a cosmetic inconsistency; this module
 * exists so the caps cannot drift apart.
 *
 * Storage is S3 (`lib/storage.ts` builds an `S3Client`) — several docblocks in
 * this area still say "Supabase Storage" and are simply wrong.
 */

/**
 * Hard ceiling on one lesson video: 5 GB (owner decision).
 *
 * THIS IS A COST GUARD, NOT A TECHNICAL LIMIT. The multipart path itself has no
 * interesting ceiling — S3 tops out at 10,000 parts x 5 GiB, and
 * `choosePartSize` keeps any size below ~47 PiB inside that. The number is here
 * because a declared size is a promise to store bytes, and stored bytes bill
 * forever: at S3 Standard's ~$0.023/GB/month, one 5 GB upload is ~$0.12 EVERY
 * MONTH, for as long as the lesson exists. An unbounded cap would make a single
 * mistaken (or malicious) file an open-ended line item on the bill.
 *
 * 5 GB comfortably clears the realistic worst case — a multi-hour 1080p H.264
 * screen recording lands around 4-8 GB — and it happens to coincide exactly
 * with S3's maximum size for a SINGLE PutObject.
 *
 * THAT COINCIDENCE IS NOT A REASON TO DROP MULTIPART, and reading it that way
 * would undo the point of this feature. A 5 GB single PUT is the worst possible
 * shape for this upload: one TCP stream throughput-capped by the
 * bandwidth-delay product, no progress, no cancel, and total loss of the
 * transfer on one dropped connection — while sitting exactly ON the boundary
 * S3 will accept at all. Multipart is what makes 5 GB usable, not merely
 * possible.
 *
 * Moving this is a ONE-LINE edit here and every route follows; the part planner
 * stays correct well above it, so raising it later needs no other change.
 */
export const MAX_LESSON_VIDEO_BYTES = 5 * 1024 * 1024 * 1024;

/** Human-readable form of the video cap, for error copy. */
export const MAX_LESSON_VIDEO_LABEL = "5 GB";

/**
 * Hard ceiling on one lesson PDF: 25 MB — deliberately UNCHANGED.
 *
 * The ask that raised the video cap was about video. A PDF that does not fit in
 * 25 MB is a scanned-image document that should have been compressed, not a
 * legitimate large upload, and PDFs still go through the single presigned PUT
 * where 25 MB is a comfortable fit.
 */
export const MAX_LESSON_PDF_BYTES = 25 * 1024 * 1024;

/** Human-readable form of the PDF cap, for error copy. */
export const MAX_LESSON_PDF_LABEL = "25 MB";

/** Lesson attachments are either a PDF or a video; the caps differ. */
export function isLessonPdfContentType(contentType: string): boolean {
  return contentType === "application/pdf";
}

/** The cap and its label for a declared content type. */
export function lessonUploadLimit(contentType: string): {
  maxBytes: number;
  label: string;
  isPdf: boolean;
} {
  const isPdf = isLessonPdfContentType(contentType);
  return isPdf
    ? { maxBytes: MAX_LESSON_PDF_BYTES, label: MAX_LESSON_PDF_LABEL, isPdf }
    : { maxBytes: MAX_LESSON_VIDEO_BYTES, label: MAX_LESSON_VIDEO_LABEL, isPdf };
}

/** The 413 copy every lesson upload route returns, phrased from the cap itself. */
export function lessonSizeExceededMessage(contentType: string): string {
  const { label, isPdf } = lessonUploadLimit(contentType);
  return isPdf ? `PDF exceeds the ${label} limit` : `Video exceeds the ${label} limit`;
}

/**
 * The cap for an upload ALREADY IN FLIGHT, derived from the object key.
 *
 * ── WHY THIS EXISTS (a real bypass, shipped in #1225) ──────────────────────
 * `lessonUploadLimit(contentType)` reads a value the CLIENT sends. That is
 * correct exactly once — on `create`, where the declared type is also what
 * picks the extension of the key the server mints. It is NOT safe on any
 * later call about the same upload, because nothing tied the two together:
 *
 *   1. POST create  { contentType: "application/pdf", sizeBytes: 20 MB }
 *      → passes the 25 MB PDF cap, returns uploadId + a key ending `.pdf`
 *   2. POST sign    { same uploadId, contentType: "video/mp4",
 *                     sizeBytes: 5 GB }
 *      → re-derives the cap from the NEW type, passes the 5 GB video cap,
 *        and hands back part URLs for a 5 GB write
 *
 * A 200x bypass of the PDF cap, with the bytes landing on a `.pdf` key.
 *
 * The key is the one thing the client cannot forge: it is built server-side
 * from `requireOrgLeader()`'s orgId and the route's lessonId, and
 * `isLessonUploadPath` re-validates its exact shape on every call. So the
 * extension already carries the upload's type, immutably, for free — no extra
 * storage, and nothing to keep in sync.
 *
 * Use this for `sign` and any other post-create endpoint. Use
 * `lessonUploadLimit` ONLY on `create`.
 *
 * Unknown extensions fail CLOSED to the PDF (smaller) cap rather than
 * defaulting to video's — an unrecognised key should never buy the larger
 * budget.
 */
export function lessonUploadLimitForPath(path: string): {
  maxBytes: number;
  label: string;
  isPdf: boolean;
} {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  // Only the video extensions the create route can actually mint earn the
  // video cap. Anything else — "pdf", or a shape this list has not seen —
  // gets the smaller one.
  const isVideo = ["mp4", "quicktime", "mov", "avi", "webm", "x-msvideo"].includes(ext);
  return isVideo
    ? { maxBytes: MAX_LESSON_VIDEO_BYTES, label: MAX_LESSON_VIDEO_LABEL, isPdf: false }
    : { maxBytes: MAX_LESSON_PDF_BYTES, label: MAX_LESSON_PDF_LABEL, isPdf: true };
}

/** 413 copy for an in-flight upload, keyed off the path rather than a claim. */
export function lessonSizeExceededMessageForPath(path: string): string {
  const { label, isPdf } = lessonUploadLimitForPath(path);
  return isPdf ? `PDF exceeds the ${label} limit` : `Video exceeds the ${label} limit`;
}

/**
 * The ONLY S3 prefix a lesson's uploads may occupy.
 *
 * Both arguments come from the SERVER — `orgId` from `requireOrgLeader()` and
 * `lessonId` from the route segment after `findOwnedLesson` has confirmed the
 * caller's org owns it. Never build this from anything in a request body.
 */
export function lessonUploadPrefix(orgId: string, lessonId: string): string {
  return `community-courses/${orgId}/${lessonId}/`;
}

/**
 * A lesson upload's object key, as minted by create/upload-url.
 *
 * `ext` is already constrained to `[a-z0-9]{1,10}` by every route's zod schema;
 * the uuid is ours. Kept here so the shape the validator below accepts and the
 * shape the routes mint can never drift apart.
 */
export function lessonUploadKey(
  orgId: string,
  lessonId: string,
  uuid: string,
  ext: string,
): string {
  return `${lessonUploadPrefix(orgId, lessonId)}${uuid}.${ext}`;
}

/** `<uuid>.<ext>` — nothing else, so no separator, dot-segment, or wildcard survives. */
const LESSON_OBJECT_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,10}$/i;

/**
 * THE OWNERSHIP CHECK for an in-flight lesson upload.
 *
 * The video multipart routes read `storagePath` off the `Video` row so a user
 * can never name another user's key. A lesson attachment has no such row —
 * nothing is persisted until the lesson is PATCHed with the finished path — so
 * the sign/complete/abort routes have to accept the key from the client. This
 * function is what makes that safe, and it is the direct analogue of that row
 * lookup rather than a weaker substitute:
 *
 *  - The prefix is rebuilt from the SERVER's `orgId` and the already-authorised
 *    `lessonId`, so a leader cannot address another org's, another lesson's, or
 *    another feature's keys no matter what they send.
 *  - The remainder must be exactly `<uuid>.<ext>`. That rejects `../`, nested
 *    paths, empty names, and anything else that could climb out of the prefix
 *    after the prefix test passes.
 *
 * A caller that has already passed `requireOrgLeader` + `findOwnedLesson` and
 * this predicate can therefore only ever act on a key it was entitled to mint.
 */
export function isLessonUploadPath(
  path: unknown,
  orgId: string,
  lessonId: string,
): path is string {
  if (typeof path !== "string") return false;
  const prefix = lessonUploadPrefix(orgId, lessonId);
  if (!path.startsWith(prefix)) return false;
  return LESSON_OBJECT_NAME.test(path.slice(prefix.length));
}
