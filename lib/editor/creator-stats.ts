/**
 * Per-student stats for an editor's assigned creator page.
 * MONEY-FREE: edit counts + durations only.
 */
import { prisma } from "@/lib/prisma";
import type { EditedPostRow } from "@/lib/editor/analytics";

export interface EditorCreatorStats {
  videosEdited: number;
  avgEditMs: number | null;
  inEditingNow: number;
}

function computeEditStats(
  rows: readonly EditedPostRow[],
): Pick<EditorCreatorStats, "videosEdited" | "avgEditMs"> {
  const doneRows = rows.filter((r) => r.editorState === "DONE");
  const durations: number[] = [];
  for (const row of doneRows) {
    if (!row.editStartedAt || !row.editDoneAt) continue;
    const ms = row.editDoneAt.getTime() - row.editStartedAt.getTime();
    if (!Number.isFinite(ms) || ms < 0) continue;
    durations.push(ms);
  }
  return {
    videosEdited: doneRows.length,
    avgEditMs:
      durations.length > 0
        ? durations.reduce((a, b) => a + b, 0) / durations.length
        : null,
  };
}

export async function getEditorCreatorStats(
  editorUserId: string,
  creatorUserId: string,
  since: Date,
): Promise<EditorCreatorStats> {
  const [doneRows, inEditingNow] = await Promise.all([
    prisma.scheduledPost.findMany({
      where: {
        userId: creatorUserId,
        editorState: "DONE",
        editedByUserId: editorUserId,
        editDoneAt: { gte: since },
      },
      select: {
        editedByUserId: true,
        editorState: true,
        editStartedAt: true,
        editDoneAt: true,
      },
    }),
    prisma.scheduledPost.count({
      where: {
        userId: creatorUserId,
        creativePhase: "EDITING",
      },
    }),
  ]);

  return {
    ...computeEditStats(doneRows),
    inEditingNow,
  };
}
