/**
 * GET  /api/org/resources?folderId= — list folders + resources in a folder (or root)
 * POST /api/org/resources — create a LINK, or RECORD a finished presigned upload
 *
 * Both POST modes are JSON. Files are NOT proxied through this handler any more:
 * the browser presigns at /api/org/resources/upload-url, PUTs the bytes straight
 * to S3, then POSTs `{ storagePath, title }` here to record the row. Proxying
 * bytes capped every upload at Vercel's ~4.5MB serverless request-body limit —
 * there is no `bodySizeLimit` escape hatch for route handlers — so PDFs and
 * videos inside the advertised 100MB/500MB caps failed with an opaque platform
 * 413 the client could not even parse as JSON.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";
import { refuseStaffResourceWrite } from "@/app/api/org/resources/write-guard";
import {
  confirmUploadSchema,
  createFileResourceFromUpload,
  createLinkResource,
  createLinkSchema,
  listAllOrgResources,
  listFolderContents,
} from "@/lib/org/resources";

export async function GET(req: NextRequest) {
  const { orgId, userId, error } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;

  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "resources");
  if (disabled) return disabled;

  // Flat catalog for Course/Roadmap attachment pickers.
  if (req.nextUrl.searchParams.get("all") === "1") {
    const resources = await listAllOrgResources(orgId!);
    return NextResponse.json({ resources });
  }

  const rawFolderId = req.nextUrl.searchParams.get("folderId");
  const folderId = rawFolderId && rawFolderId.length > 0 ? rawFolderId : null;
  const contents = await listFolderContents(orgId!, folderId);
  if (!contents) {
    return NextResponse.json({ error: "Folder not found" }, { status: 404 });
  }
  return NextResponse.json(contents);
}

async function postHandler(req: NextRequest) {
  const { orgId, userId, teamRole, error } =
    await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  const staffDenied = refuseStaffResourceWrite(teamRole);
  if (staffDenied) return staffDenied;

  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "resources");
  if (disabled) return disabled;

  // A non-JSON body used to reach `req.formData()` and throw into the error
  // boundary as a 500. A wrong Content-Type is a client mistake -> 400.
  const contentType = req.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return NextResponse.json(
      { error: "Expected a JSON body (application/json)" },
      { status: 400 },
    );
  }

  const body = await req.json().catch(() => null);
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Recording a finished direct-to-S3 upload.
  if ("storagePath" in body) {
    const parsed = confirmUploadSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid input" },
        { status: 400 },
      );
    }
    const result = await createFileResourceFromUpload({
      orgId: orgId!,
      userId: userId!,
      folderId: parsed.data.folderId ?? null,
      title: parsed.data.title,
      storagePath: parsed.data.storagePath,
    });
    if ("error" in result) {
      const status =
        result.error === "Invalid upload path"
          ? 403
          : result.error === "Folder not found" ||
              result.error === "Upload not found"
            ? 404
            : result.error === "File too large"
              ? 413
              : 400;
      return NextResponse.json({ error: result.error }, { status });
    }
    return NextResponse.json({ resource: result.resource }, { status: 201 });
  }

  const parsed = createLinkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const result = await createLinkResource(orgId!, userId!, parsed.data);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  return NextResponse.json({ resource: result.resource }, { status: 201 });
}

export const POST = routeHandler("org/resources POST", postHandler);
