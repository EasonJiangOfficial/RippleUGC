/**
 * GET  /api/org/resources?folderId= — list folders + resources in a folder (or root)
 * POST /api/org/resources — create LINK (JSON) or upload file (multipart)
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  createFileResource,
  createLinkResource,
  createLinkSchema,
  kindFromMime,
  listAllOrgResources,
  listFolderContents,
  maxBytesForKind,
} from "@/lib/org/resources";

export async function GET(req: NextRequest) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;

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
  const { orgId, userId, error } = await requireOrgLeader();
  if (error) return error;

  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body = await req.json().catch(() => null);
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

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "file is required" }, { status: 400 });
  }
  const titleRaw = form.get("title");
  const folderRaw = form.get("folderId");
  const title =
    typeof titleRaw === "string" && titleRaw.trim()
      ? titleRaw.trim()
      : file.name;
  const folderId =
    typeof folderRaw === "string" && folderRaw.length > 0 ? folderRaw : null;

  const mimeType = file.type || "application/octet-stream";
  const kind = kindFromMime(mimeType);
  if (!kind) {
    return NextResponse.json({ error: "Unsupported file type" }, { status: 400 });
  }
  if (file.size > maxBytesForKind(kind)) {
    return NextResponse.json({ error: "File too large" }, { status: 413 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await createFileResource({
    orgId: orgId!,
    userId: userId!,
    folderId,
    title,
    filename: file.name,
    mimeType,
    buffer,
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
  return NextResponse.json({ resource: result.resource }, { status: 201 });
}

export const POST = withJsonErrorBoundary("org/resources POST", postHandler);
