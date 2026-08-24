/**
 * Repair the rows a PLANNER LABEL turned into a fake hand-off.
 *
 * Until the guard in `lib/posts/editor-hold.ts`
 * (`entersEditorHoldWithoutHandOff`), a plain
 * `PATCH /api/posts/[id] { creativePhase: "EDITING" }` from the planner wrote
 * the SAME column the editor hold reads. Those rows are, with nothing sent to
 * anybody: listed on `/editing` as "Sent to your editor" with a "Pull it back"
 * button, shown in the org editor's queue, and HELD FROM PUBLISHING FOREVER
 * (worker/index.ts). The code fix stops new ones; only this fixes the written
 * ones.
 *
 * ── The criterion ──────────────────────────────────────────────────────────
 * A row is repaired only when it is in EDITING and NOTHING on it shows an
 * editor was ever involved:
 *
 *   editorState  = NOT_STARTED   (no editor pressed Start)
 *   editStartedAt / editDoneAt / editorDeliveredAt / editedVideoId all NULL
 *   editedByUserId               NULL   (no editor holds the claim lock)
 *   editRevisionCount = 0        (never came back for changes)
 *   0 PostEditAsset rows         (no clips were ever staged for an editor)
 *
 * ponytail: this is a HEURISTIC, not a record. Main stores no hand-off
 * timestamp, so a hand-off made minutes ago of a single finished video with no
 * staged clips looks identical to a planner label. `--min-age-hours` (default
 * 24) is the knob that keeps a fresh, genuine hand-off out of the sweep; drop
 * it to 0 only if you know the queue is quiet. Add a real `handedOffAt` column
 * and this heuristic can go away.
 *
 * Repaired rows go to FILMING — where `planFootageTransition` expects a post
 * whose clips are ready to send, so the creator can hand it off for real.
 *
 * Dry run (DEFAULT — reads only):
 *   npx dotenv -e .env.local -- npx tsx scripts/repair-fake-editor-holds.ts
 * Apply:
 *   npx dotenv -e .env.local -- npx tsx scripts/repair-fake-editor-holds.ts --apply
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { EDITOR_HOLD_PHASE } from "@/lib/posts/editor-hold";

const TAG = "[repair-fake-editor-holds]";

function flagValue(name: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const n = Number(hit.split("=")[1]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const minAgeHours = flagValue("min-age-hours", 24);
  const cutoff = new Date(Date.now() - minAgeHours * 60 * 60 * 1000);

  const candidates = await prisma.scheduledPost.findMany({
    where: {
      creativePhase: EDITOR_HOLD_PHASE,
      editorState: "NOT_STARTED",
      editStartedAt: null,
      editDoneAt: null,
      editorDeliveredAt: null,
      editedVideoId: null,
      editedByUserId: null,
      editRevisionCount: 0,
      updatedAt: { lt: cutoff },
      editAssets: { none: {} },
    },
    select: {
      id: true,
      userId: true,
      status: true,
      description: true,
      scheduledAt: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "asc" },
  });

  console.log(
    `${TAG} ${candidates.length} row(s) in ${EDITOR_HOLD_PHASE} with no sign an editor was ever involved (idle > ${minAgeHours}h).`,
  );
  for (const row of candidates) {
    console.log(
      `${TAG}   ${row.id} user=${row.userId} status=${row.status} scheduledAt=${row.scheduledAt?.toISOString() ?? "null"} "${(row.description ?? "").slice(0, 60)}"`,
    );
  }

  if (candidates.length === 0) return;
  if (!apply) {
    console.log(`${TAG} DRY RUN — nothing written. Re-run with --apply to fix.`);
    return;
  }

  const { count } = await prisma.scheduledPost.updateMany({
    where: { id: { in: candidates.map((r) => r.id) } },
    data: { creativePhase: "FILMING" },
  });
  console.log(`${TAG} Moved ${count} row(s) back to FILMING.`);
}

main()
  .catch((err) => {
    console.error(`${TAG} failed:`, err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
