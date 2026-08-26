/**
 * lib/editing/edit-assets.ts — THE RULES FOR THE MULTI-FILE EDITOR HAND-OFF.
 *
 * PURE ON PURPOSE. No Prisma, no S3, no `next/*`, no React, so the browser and
 * the route handler import the SAME functions. The predicate that greys out the
 * drop zone and the predicate the server enforces must not be two
 * implementations of one rule.
 *
 * ── Provenance ───────────────────────────────────────────────────────────────
 * Ported from the V2 branch's `lib/editing/ingredients.ts`, which was removed
 * from main along with the whole `EditRequest*` family. Removing that family was
 * right (it was a second, duplicate data model for a loop main already owns on
 * `ScheduledPost`); removing the MULTI-FILE CAPABILITY with it was not. This
 * module is that capability, rebuilt on the substrate main kept.
 *
 * What was cut from the V2 file, and why:
 *   - `evaluateEditRequestReadiness` and the whole `EditRequestBlocker` union.
 *     That predicate answered "may this EditRequest be SUBMITTED", and there is
 *     no EditRequest here. Main's hand-off is a PATCH on the post
 *     (`footageAction: "HAND_OFF"`), already gated by
 *     `resolveSendClipsAccess` / `canSeeAutoEditingUi`. A second gate would be a
 *     second rule to drift.
 *   - Everything the V2 file had already cut: plan tiers, credits, trial caps.
 *
 * What CHANGED, deliberately:
 *   - `MAX_EDIT_ASSET_TOTAL_BYTES` IS NOW ENFORCED. On V2 it was dead code: its
 *     only caller passed a hardcoded `existingBytes: 0`, so ten files each under
 *     the 500 MB video cap really did total 5 GB for one request. Here
 *     `existingBytes` is summed FROM THE DATABASE, server-side, over every row
 *     already attached to the post — see `app/api/posts/[id]/edit-assets`.
 *   - The per-post file count is 20 rather than V2's 10. The owner's ask is
 *     explicitly "multiple clips, videos, images, sounds": a b-roll-heavy brief
 *     runs past ten items. The TOTAL BYTES cap, not the count, is the cost
 *     ceiling; the count only stops a scripted client minting unbounded rows.
 */

/** Asset categories. Mirrors `PostEditAsset.kind`. */
export const EDIT_ASSET_KINDS = ["IMAGE", "VIDEO", "AUDIO"] as const;

export type EditAssetKind = (typeof EDIT_ASSET_KINDS)[number];

/**
 * THE MIME ALLOWLIST.
 *
 * An allowlist, never a denylist, and never a `startsWith("image/")` prefix
 * test: `image/svg+xml` is a scriptable document that happens to start with
 * `image/`, and handing one to an editor's browser is stored XSS. It is
 * deliberately absent below.
 *
 * The three families are the three the owner named. Videos are the clips, images
 * are stills and overlays, audio is sound effects and music beds.
 */
export const EDIT_ASSET_MIME_KINDS: Readonly<Record<string, EditAssetKind>> =
  Object.freeze({
    // Images — stills, overlays, thumbnails.
    "image/jpeg": "IMAGE",
    "image/png": "IMAGE",
    "image/webp": "IMAGE",
    "image/gif": "IMAGE",
    "image/avif": "IMAGE",
    "image/heic": "IMAGE",
    "image/heif": "IMAGE",
    // Video — the clips themselves. Same five containers phones and cameras
    // actually produce; `video/quicktime` is what an iPhone .mov reports.
    "video/mp4": "VIDEO",
    "video/quicktime": "VIDEO",
    "video/webm": "VIDEO",
    "video/x-msvideo": "VIDEO",
    "video/x-matroska": "VIDEO",
    // Audio — sound effects, voiceover takes, music beds.
    "audio/mpeg": "AUDIO",
    "audio/mp4": "AUDIO",
    "audio/aac": "AUDIO",
    "audio/wav": "AUDIO",
    "audio/x-wav": "AUDIO",
    "audio/ogg": "AUDIO",
    "audio/webm": "AUDIO",
    "audio/flac": "AUDIO",
  });

/**
 * The `accept` attribute for a file input. DERIVED from the allowlist, so the
 * picker and the server can never drift into offering what the server refuses.
 */
export const EDIT_ASSET_ACCEPT_ATTRIBUTE =
  Object.keys(EDIT_ASSET_MIME_KINDS).join(",");

/**
 * PER-FILE SIZE CAP, by kind. VIDEO's 500 MB is the same figure both existing
 * upload paths on main already use (`lib/videos/upload-limits`), so a raw clip
 * and a post video share ONE limit rather than two that drift.
 */
export const MAX_EDIT_ASSET_BYTES: Readonly<Record<EditAssetKind, number>> =
  Object.freeze({
    IMAGE: 25 * 1024 * 1024,
    VIDEO: 500 * 1024 * 1024,
    AUDIO: 50 * 1024 * 1024,
  });

/** PER-POST FILE-COUNT CAP. See the module docblock for why it is 20. */
export const MAX_EDIT_ASSETS_PER_POST = 20;

/**
 * PER-POST TOTAL BYTES. Without it, ten files each individually under the
 * 500 MB video cap total 5 GB for one hand-off.
 */
export const MAX_EDIT_ASSET_TOTAL_BYTES = 1024 * 1024 * 1024;

/** Longest stored filename (display only; the storage KEY is server-derived). */
export const MAX_EDIT_ASSET_FILENAME_LENGTH = 120;

/** Look up a kind, or `null` if the MIME type is not allowlisted. */
export function editAssetKindFromMime(
  contentType: string | null | undefined,
): EditAssetKind | null {
  if (!contentType) return null;
  // Strip any `; charset=...` / `;codecs=...` parameter and normalise case
  // before the lookup. Browsers really do send `audio/webm;codecs=opus`, and an
  // exact-match allowlist that ignored that would reject a legitimate recording.
  const bare = contentType.split(";")[0]!.trim().toLowerCase();
  return EDIT_ASSET_MIME_KINDS[bare] ?? null;
}

/** The per-file cap for a kind. */
export function maxEditAssetBytesForKind(kind: EditAssetKind): number {
  return MAX_EDIT_ASSET_BYTES[kind];
}

/**
 * Make a client filename safe to embed in a storage key AND to store.
 *
 * Not cosmetic: a name is echoed back to the editor's browser and pasted into a
 * storage key, so traversal tokens, backslashes and spaces are removed at the
 * boundary rather than escaped at every reader.
 */
export function sanitizeEditAssetFilename(raw: string): string {
  const base = (raw ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFKD")
    // Anything outside this set, spaces included, becomes a dash.
    .replace(/[^A-Za-z0-9._-]/g, "-")
    // `..` is a traversal token even mid-name.
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    // A leading dot would make the object hidden; a leading dash is hostile to
    // CLIs that later handle these files.
    .replace(/^[.-]+/, "")
    .replace(/[.-]+$/, "")
    .slice(0, MAX_EDIT_ASSET_FILENAME_LENGTH);
  return cleaned.length > 0 ? cleaned : "clip";
}

/** The lowercase extension for a storage key, derived from the safe filename. */
export function editAssetExtension(filename: string, kind: EditAssetKind): string {
  const parts = sanitizeEditAssetFilename(filename).split(".");
  const ext = parts.length > 1 ? parts.pop()! : "";
  if (/^[A-Za-z0-9]{1,8}$/.test(ext)) return ext.toLowerCase();
  return kind === "IMAGE" ? "jpg" : kind === "AUDIO" ? "mp3" : "mp4";
}

// ===========================================================================
// UPLOAD ADMISSION — the one gate, run on the server, mirrored in the client
// ===========================================================================

export type EditAssetRefusal =
  | { ok: false; status: 415; reason: "UNSUPPORTED_TYPE"; message: string }
  | { ok: false; status: 413; reason: "FILE_TOO_LARGE"; message: string }
  | { ok: false; status: 413; reason: "POST_TOO_LARGE"; message: string }
  | { ok: false; status: 400; reason: "TOO_MANY_ASSETS"; message: string };

export type EditAssetAdmission =
  | { ok: true; kind: EditAssetKind; contentType: string }
  | EditAssetRefusal;

/**
 * Decide whether one more file may be attached to a post's hand-off.
 *
 * `sizeBytes` is a CLIENT CLAIM and this function knows it. It is used for
 * exactly two things: refusing an obviously-oversized upload BEFORE a URL is
 * minted for it, and computing the exact `Content-Length` the route then BINDS
 * INTO THE PRESIGNED SIGNATURE (`createSignedUploadUrl`'s third argument, and
 * the per-part length for multipart). S3 recomputes the signature from the
 * request's real `Content-Length` and refuses any mismatch before a byte is
 * stored, so a claim is not merely trusted: it is the ceiling S3 enforces.
 *
 * `existingCount` / `existingBytes` are NOT client input. The route sums them
 * from `PostEditAsset` rows already on the post, which is the whole difference
 * between this cap and the V2 one that never fired.
 */
export function admitEditAssetUpload(input: {
  contentType: string;
  sizeBytes: number;
  /** Files already attached to this post. Server-derived. */
  existingCount: number;
  /** Bytes already attached to this post. Server-derived. */
  existingBytes: number;
}): EditAssetAdmission {
  const kind = editAssetKindFromMime(input.contentType);
  if (!kind) {
    return {
      ok: false,
      status: 415,
      reason: "UNSUPPORTED_TYPE",
      message:
        "That file type is not supported. Add videos, photos, or sound files.",
    };
  }

  if (input.existingCount >= MAX_EDIT_ASSETS_PER_POST) {
    return {
      ok: false,
      status: 400,
      reason: "TOO_MANY_ASSETS",
      message: `One post can hold at most ${MAX_EDIT_ASSETS_PER_POST} files for your editor.`,
    };
  }

  if (
    !Number.isInteger(input.sizeBytes) ||
    input.sizeBytes <= 0 ||
    input.sizeBytes > maxEditAssetBytesForKind(kind)
  ) {
    return {
      ok: false,
      status: 413,
      reason: "FILE_TOO_LARGE",
      message: `Each ${kind.toLowerCase()} file must be under ${formatBytes(
        maxEditAssetBytesForKind(kind),
      )}.`,
    };
  }

  if (input.existingBytes + input.sizeBytes > MAX_EDIT_ASSET_TOTAL_BYTES) {
    return {
      ok: false,
      status: 413,
      reason: "POST_TOO_LARGE",
      message: `All the files on one post must total under ${formatBytes(
        MAX_EDIT_ASSET_TOTAL_BYTES,
      )}. You have ${formatBytes(input.existingBytes)} attached already.`,
    };
  }

  const bare = input.contentType.split(";")[0]!.trim().toLowerCase();
  return { ok: true, kind, contentType: bare };
}

/** Human-readable byte size for UI copy and refusal messages. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${Math.round((bytes / (1024 * 1024 * 1024)) * 10) / 10} GB`;
  }
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
