/**
 * Update / delete a lesson (leader only).
 *  - PATCH  /api/community/courses/lessons/[id]   → title/description/resources/
 *           sortOrder, and videoPath/durationSec after an upload completes
 *  - DELETE /api/community/courses/lessons/[id]   → delete the lesson + its video
 *
 * Ownership: the lesson's module's course must belong to the acting community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { findOwnedLesson, resourceSchema } from "@/lib/community/courses";
import { deleteStorageObject } from "@/lib/storage";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const patchSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(10000).nullable().optional(),
    resources: resourceSchema.nullable().optional(),
    sortOrder: z.number().int().min(0).optional(),
    // A lesson is a video, an uploaded PDF, or written text.
    contentType: z.enum(["VIDEO", "PDF", "TEXT"]).optional(),
    // Set after the browser PUTs the file to the signed upload URL.
    videoPath: z.string().max(1024).nullable().optional(),
    pdfPath: z.string().max(1024).nullable().optional(),
    textContent: z.string().max(100000).nullable().optional(),
    durationSec: z.number().int().min(0).max(86400).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const { id } = await params;

  const owned = await findOwnedLesson(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Replacing the video or PDF → best-effort delete the old object so we don't
  // orphan it in storage.
  if (
    parsed.data.videoPath !== undefined &&
    owned.videoPath &&
    owned.videoPath !== parsed.data.videoPath
  ) {
    await deleteStorageObject(owned.videoPath).catch(() => {});
  }
  if (
    parsed.data.pdfPath !== undefined &&
    owned.pdfPath &&
    owned.pdfPath !== parsed.data.pdfPath
  ) {
    await deleteStorageObject(owned.pdfPath).catch(() => {});
  }

  const data = {
    ...parsed.data,
    resources: parsed.data.resources === null ? undefined : parsed.data.resources,
  };
  const lesson = await prisma.lesson.update({ where: { id }, data });
  return NextResponse.json({ lesson });
}

export const PATCH = withJsonErrorBoundary("community/courses/lessons/[id] PATCH", patchHandler);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const { id } = await params;

  const owned = await findOwnedLesson(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  if (owned.videoPath) await deleteStorageObject(owned.videoPath).catch(() => {});
  if (owned.pdfPath) await deleteStorageObject(owned.pdfPath).catch(() => {});
  await prisma.lesson.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary("community/courses/lessons/[id] DELETE", deleteHandler);
