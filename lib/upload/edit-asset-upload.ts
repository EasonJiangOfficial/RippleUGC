/**
 * The client-side uploader for EDITOR HAND-OFF ASSETS (clips, stills, sounds).
 *
 * Deliberately the THIN half, exactly like `lib/upload/video-upload.ts`: the
 * transfer loop — parallel parts, the shared global part budget, honest byte
 * progress, real `AbortSignal` cancellation, per-part retry — all lives in
 * `lib/upload/multipart-upload.ts` and is reused verbatim. This file is only
 * "which endpoints, and what gets created".
 *
 * A second hand-rolled uploader is exactly the thing that module exists to
 * prevent: before it there were five, one of which multiplied its progress by
 * 90 so a finished transfer showed 90%.
 *
 * The one shape difference from videos: this route mints the row AND decides
 * single-vs-multipart in ONE `presign` call, because the server has to take the
 * post's row lock and check the per-post byte cap before it will hand out any
 * URL at all. So the client asks once and is told which mode it got.
 */
import { aggregateProgress } from "@/lib/upload/part-plan";
import {
  UploadCancelledError,
  readError,
  resolveDeps,
  runMultipartUpload,
  type MultipartSession,
  type UploadDeps,
  type UploadOptions,
  type UploadableFile,
  type UploadedPart,
} from "@/lib/upload/multipart-upload";

export {
  UploadCancelledError,
  isUploadCancelled,
  type UploadOptions,
  type UploadableFile,
} from "@/lib/upload/multipart-upload";

/** The refusal a cap or an allowlist produced, with the server's own words. */
export class EditAssetRefusedError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "EditAssetRefusedError";
    this.status = status;
  }
}

type PresignResponse =
  | { assetId: string; kind: string; filename: string; mode: "single"; uploadUrl: string }
  | {
      assetId: string;
      kind: string;
      filename: string;
      mode: "multipart";
      uploadId: string;
      partSize: number;
      parts: { partNumber: number; start: number; end: number; url: string }[];
    };

export interface UploadedEditAsset {
  assetId: string;
  kind: string;
  filename: string;
  sizeBytes: number;
}

function endpoint(postId: string): string {
  return `/api/posts/${encodeURIComponent(postId)}/edit-assets`;
}

/**
 * Upload one file onto a post's editor hand-off.
 *
 * Resolves once the object is CONFIRMED present in storage, so a caller that
 * awaits this and then refetches the list will see the file.
 */
export async function uploadEditAssetFile(
  postId: string,
  file: UploadableFile,
  options: UploadOptions = {},
  depsOverride?: Partial<UploadDeps>,
): Promise<UploadedEditAsset> {
  const deps = resolveDeps(depsOverride);
  if (options.signal?.aborted) throw new UploadCancelledError();

  const url = endpoint(postId);

  const presignRes = await deps.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      op: "presign",
      filename: file.name,
      contentType: file.type,
      sizeBytes: file.size,
    }),
  });
  if (!presignRes.ok) {
    // A 413/415/400 here is a RULE, not a fault: the server's sentence is the
    // one the creator should read, so it is carried through rather than
    // replaced with a generic "upload failed".
    throw new EditAssetRefusedError(
      await readError(
        presignRes,
        "Ripple could not add that file. Try again in a moment. If it keeps failing, take it out and pick it again.",
      ),
      presignRes.status,
    );
  }
  const presign = (await presignRes.json()) as PresignResponse;

  if (presign.mode === "single") {
    await deps.put({
      url: presign.uploadUrl,
      body: file.slice(0, file.size),
      // MUST match the declared type exactly: the signature binds content-type
      // as well as content-length.
      contentType: file.type,
      onProgress: (loaded) => options.onProgress?.(aggregateProgress({ 1: loaded }, file.size)),
      signal: options.signal,
    });
  } else {
    const session: MultipartSession = {
      partSize: presign.partSize,
      signedParts: presign.parts.map((p) => ({ partNumber: p.partNumber, url: p.url })),
      // No `signParts`: the 500 MB per-file cap means presign already signed
      // every part, exactly as `/api/videos/multipart/create` does.
      complete: async (completedParts: readonly UploadedPart[], signal?: AbortSignal) => {
        const res = await deps.fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            op: "complete",
            assetId: presign.assetId,
            uploadId: presign.uploadId,
            parts: completedParts,
          }),
          signal,
        });
        if (!res.ok) throw new Error(await readError(res, "Failed to finish upload"));
      },
      // Sent WITHOUT the caller's signal, so cancelling the upload does not
      // also cancel its own cleanup request.
      abort: async () => {
        await deps.fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            op: "abort",
            assetId: presign.assetId,
            uploadId: presign.uploadId,
          }),
        });
      },
    };
    await runMultipartUpload(file, session, options, deps);
  }

  const confirmRes = await deps.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op: "confirm", assetId: presign.assetId }),
  });
  if (!confirmRes.ok) {
    throw new Error(await readError(confirmRes, "That upload did not finish."));
  }
  const { asset } = (await confirmRes.json()) as {
    asset: { id: string; kind: string; filename: string; sizeBytes: number };
  };

  options.onProgress?.(100);
  return {
    assetId: asset.id,
    kind: asset.kind,
    filename: asset.filename,
    sizeBytes: asset.sizeBytes,
  };
}

/** Remove one file from a post's hand-off, object and row. */
export async function deleteEditAsset(
  postId: string,
  assetId: string,
  depsOverride?: Partial<UploadDeps>,
): Promise<void> {
  const deps = resolveDeps(depsOverride);
  const res = await deps.fetch(
    `${endpoint(postId)}?assetId=${encodeURIComponent(assetId)}`,
    { method: "DELETE" },
  );
  if (!res.ok) throw new Error(await readError(res, "Could not remove that file."));
}
