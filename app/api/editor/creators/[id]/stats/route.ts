import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorCreatorStats } from "@/lib/editor/creator-stats";
import { parseWorkspacePeriod } from "@/lib/workspace/period";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { userId, creatorUserIds, error } = await requireEditor();
  if (error) return error;

  if (!creatorUserIds.includes(id)) {
    return NextResponse.json({ error: "Student not found" }, { status: 404 });
  }

  const { period, since } = parseWorkspacePeriod(
    new URL(req.url).searchParams.get("period"),
  );

  const stats = await getEditorCreatorStats(userId, id, since);

  return NextResponse.json({ period, stats });
}
