import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorStudentVideos } from "@/lib/editor/videos";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { creatorUserIds, error } = await requireEditor();
  if (error) return error;
  if (!creatorUserIds.includes(id)) {
    return NextResponse.json({ error: "Student not found" }, { status: 404 });
  }

  const result = await getEditorStudentVideos(creatorUserIds, id);
  if (!result) {
    return NextResponse.json({ error: "Student not found" }, { status: 404 });
  }

  return NextResponse.json({ student: result.student, videos: result.videos });
}
