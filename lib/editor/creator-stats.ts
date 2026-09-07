import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * Per-student stats for an editor's assigned creator page.
 * MONEY-FREE: edit counts + durations only.
 */
import { prisma } from "@/lib/prisma";
import {
  resolveEditDurationMs,
  type EditedPostRow,
} from "@/lib/editor/analytics";

export interface EditorCreatorStats {
  videosEdited: number;
  avgEditMs: number | null;
  inEditingNow: number;
}

/**
 * F6: reuse the shared `resolveEditDurationMs` so the per-student page averages
 * NET-of-breaks durations (incl. F5's genuine-zero rule) identical to the editor
 * dashboard / productivity resolver — not raw stamp deltas, which over-count
 * break time and collapse to null on a revision-reset row that nulled its stamps.
 */
function computeEditStats(
  rows: readonly EditedPostRow[],
): Pick<EditorCreatorStats, "videosEdited" | "avgEditMs"> {
  const doneRows = rows.filter((r) => r.editorState === "DONE");
  const durations: number[] = [];
  for (const row of doneRows) {
    const ms = resolveEditDurationMs(row); // NET of breaks (req F / F5)
    if (ms == null) continue;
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
        editNetMs: true, // F6: prefer stored net-of-breaks duration
        editBreakCount: true, // F5: disambiguates a genuine-zero net from legacy
      },
    }),
    prisma.scheduledPost.count({
      where: {
        userId: creatorUserId,
        ...OUT_AT_EDITOR_WHERE,
      },
    }),
  ]);

  return {
    ...computeEditStats(doneRows),
    inEditingNow,
  };
}
