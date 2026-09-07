/**
 * Presigned upload URL for an org-resources file (org leader only).
 *  - POST /api/org/resources/upload-url
 *      body: { filename, contentType, sizeBytes, folderId? }
 *      → { uploadUrl, storagePath }
 *
 * The browser PUTs the file straight to S3, then POSTs
 * `{ storagePath, title, folderId? }` to /api/org/resources to record the row.
 * Same shape as the sibling lesson upload
 * (app/api/community/courses/lessons/[id]/upload-url).
 *
 * The server stays the sole authority on the object key
 * (`org-resources/{sessionOrgId}/{cuid}/{sanitized-filename}`), on the MIME
 * allowlist and on the size cap — a client-supplied key is never trusted, and
 * the recording step re-verifies the stored object before writing a row.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";
import { refuseStaffResourceWrite } from "@/app/api/org/resources/write-guard";
import {
  createOrgResourceUploadTarget,
  uploadUrlSchema,
} from "@/lib/org/resources";

async function postHandler(req: NextRequest) {
  const { orgId, userId, teamRole, error } =
    await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  const staffDenied = refuseStaffResourceWrite(teamRole);
  if (staffDenied) return staffDenied;

  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "resources");
  if (disabled) return disabled;

  const parsed = uploadUrlSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const result = await createOrgResourceUploadTarget({
    orgId: orgId!,
    folderId: parsed.data.folderId ?? null,
    filename: parsed.data.filename,
    contentType: parsed.data.contentType,
    sizeBytes: parsed.data.sizeBytes,
  });
  if ("error" in result) {
    const status =
      result.error === "Folder not found"
        ? 404
        : result.error === "File too large"
          ? 413
          : 400;
    return NextResponse.json({ error: result.error }, { status });
  }

  return NextResponse.json({
    uploadUrl: result.uploadUrl,
    storagePath: result.storagePath,
  });
}

export const POST = routeHandler(
  "org/resources/upload-url POST",
  postHandler,
);
