/**
 * lib/editor/pool-mint.ts — the RAW-arrival mint sweep for the Ultra editor
 * pool (Inc 6b, ultra-workflow-v2.md §1). Mints one AVAILABLE EditTask per open
 * Ultra script row that does not yet have a pool task, then alerts the org's
 * pool editors that new work is available.
 *
 * TRIGGER (pilot): the canonical trigger is a metadata-only Drive `files.list`
 * poll of each creator's RAW folder (never download — the never-import-raw rule
 * holds). That Drive plumbing lands with Inc-8; until then this sweep opens
 * tasks for every open Ultra script row (creativePhase NOT_STARTED, videoId
 * null, ultraScriptDroppedAt set) — the editor pairs the RAW clip to the row on
 * their board by eyeballing the reference video (owner-confirmed, no numbering
 * SOP). Idempotent: `mintEditTask` is a P2002 no-op on a re-run.
 *
 * lib-only: imported by the worker cron (worker/index.ts). Never imports Next.js.
 */
import { prisma } from "@/lib/prisma";
import { mintEditTask } from "@/lib/editor/pool";
import { createNotification } from "@/lib/notification-service";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/** Cap per sweep so a backlog can't build an unbounded mint batch. */
const MAX_MINT = 200;

export interface PoolMintSummary {
  readonly minted: number;
}

/**
 * Find open Ultra script rows without a pool task and mint AVAILABLE tasks. On
 * a fresh mint, notify every editor of that row's org (best-effort, dedupe-
 * keyed per task+editor so a re-sweep can't spam). Returns the count actually
 * created (idempotent skips are not counted).
 */
export async function mintPoolTasksForOpenUltraRows(): Promise<PoolMintSummary> {
  const rows = await prisma.scheduledPost.findMany({
    where: {
      ultraScriptDroppedAt: { not: null },
      videoId: null,
      creativePhase: "NOT_STARTED",
      editTask: { is: null },
      user: { plan: "ULTRA" },
      campaign: {
        brandId: { not: null },
        brand: { orgType: { not: COMMUNITY_ORG_TYPE } },
      },
    },
    orderBy: { createdAt: "asc" },
    take: MAX_MINT,
    select: {
      id: true,
      description: true,
      script: true,
      campaign: { select: { brandId: true } },
    },
  });

  let minted = 0;
  for (const row of rows) {
    const result = await mintEditTask(row.id);
    if (!result.created) continue;
    minted += 1;
    const brandId = row.campaign?.brandId ?? null;
    if (brandId) {
      await notifyPoolEditors(brandId, row.id, row.description || row.script || "");
    }
  }
  return { minted };
}

/**
 * Alert every pool editor (EDITOR / HEAD_EDITOR team member) of the org that a
 * new edit is available. Best-effort — a notify failure never fails the mint.
 * (Email throttle to still-unclaimed-after-~15min per plan §1 is deferred to
 * the Inc-8 Drive-poll wiring; this is the instant in-app + email signal.)
 */
async function notifyPoolEditors(
  brandId: string,
  scheduledPostId: string,
  label: string,
): Promise<void> {
  const editors = await prisma.brandTeamMember
    .findMany({
      where: { brandId, role: { in: ["EDITOR", "HEAD_EDITOR"] } },
      select: { userId: true },
    })
    .catch(() => [] as { userId: string }[]);

  const title = "New edit available";
  const trimmed = label.trim();
  const body = trimmed
    ? `A new video is ready to claim in the editor queue: "${trimmed.slice(0, 120)}".`
    : "A new video is ready to claim in the editor queue.";

  for (const { userId } of editors) {
    await createNotification({
      userId,
      type: "EDITOR_POOL_TASK_AVAILABLE",
      title,
      body,
      linkUrl: "/editor/queue",
      dedupeKey: `editor-pool-available:${scheduledPostId}:${userId}`,
    }).catch(() => {});
  }
}
