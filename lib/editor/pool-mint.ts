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
import { ultraPlannerMintWhere } from "@/lib/editor/pool-eligibility";

/** Cap per sweep so a backlog can't build an unbounded mint batch. */
const MAX_MINT = 200;

export interface PoolMintSummary {
  readonly minted: number;
}

/**
 * The eligibility predicate for "open Ultra script row that still needs a pool
 * task" — the SINGLE source of truth shared by the global 5-min sweep
 * ({@link mintPoolTasksForOpenUltraRows}) and the per-creator RAW-arrival mint
 * ({@link mintOpenUltraRowsForCreator}) so the two can never drift.
 *
 * Eligibility keys on the CREATOR'S PLAN, never the campaign's brand shape
 * (owner: Ultra is Ripple's own creator offer, unrelated to brands). The retired
 * `campaign: { brandId not null, brand.orgType not COMMUNITY }` predicate is GONE
 * so an Ultra creator's OWN (brand-null) and COMMUNITY rows are swept too —
 * mintEditTask fail-closes only for NON-Ultra creators.
 *
 * ⚠️⚠️ MOVED TO lib/editor/pool-eligibility.ts — DO NOT RE-INLINE IT.
 * The plan gate and the `ultraScriptDroppedAt` provenance requirement used to sit
 * five lines apart in this function, and that separation was a TRAP: widening the
 * plan gate alone ships a feature that matches ZERO rows, because
 * `ultraScriptDroppedAt` is null on every non-ULTRA row (0 in production). They
 * now live in ONE function so they cannot be changed independently again.
 *
 * READ THE HEADER of pool-eligibility.ts before touching pool entry. It records
 * why the ULTRA planner sweep stays ULTRA-only and how PRO/MAX actually get in
 * (an explicit, CHARGED `EditRequest` — owner spec Q12.5), plus the complete
 * enumerated gate-site map.
 *
 * `creatorUserId` narrows the sweep to one creator (the RAW-arrival path); omit
 * it for the global sweep.
 */
function openUltraScriptRowWhere(creatorUserId?: string): Record<string, unknown> {
  return ultraPlannerMintWhere(creatorUserId) as Record<string, unknown>;
}

/**
 * TOMBSTONE (2026-08-14) — `mintPoolTasksForOpenUltraRows` and its private
 * `notifyPoolEditors` helper were deleted with the Ripple-operated
 * managed-creator program (owner: "VA and editor service should be on brand and
 * community side not ripple side").
 *
 * It was the GLOBAL 5-minute sweep behind the `editor-pool-mint` cron. Its
 * predicate ({@link ultraPlannerMintWhere}) requires `ultraScriptDroppedAt !=
 * null`, and the ONLY writer of that column was the `ultra-script-drop` cron,
 * which went in the same change. So the sweep could never match a row again;
 * production held 0 such rows and 0 VaAssignment rows when it was removed.
 *
 * The per-creator sibling below is deliberately KEPT: it is wired into the
 * shared Drive tick via lib/editor/raw-footage-signal.ts, which serves the live
 * editing marketplace, and it sends its own footage-ready notification.
 */

/**
 * The per-creator RAW-arrival mint. Mints an AVAILABLE pool task for every OPEN
 * Ultra script row belonging to `creatorUserId` that does not yet have one
 * (idempotent — {@link mintEditTask} is a P2002 no-op on a re-run). Returns the
 * count actually created.
 *
 * Deliberately does NOT call {@link notifyPoolEditors}: the RAW-arrival flow
 * (lib/editor/raw-footage-signal.ts) sends its OWN footage-ready notification —
 * stamping every live task and pinging the creator's assigned editors (with a
 * platform-org fallback) — which supersedes the mint's per-row org ping and,
 * unlike it, also covers the common brand-null own-content case. Keeping the two
 * notifications separate here avoids double-pinging on the same footage event.
 */
export async function mintOpenUltraRowsForCreator(
  creatorUserId: string,
): Promise<PoolMintSummary> {
  const rows = await prisma.scheduledPost.findMany({
    where: openUltraScriptRowWhere(creatorUserId),
    orderBy: { createdAt: "asc" },
    take: MAX_MINT,
    select: { id: true },
  });

  let minted = 0;
  for (const row of rows) {
    const result = await mintEditTask(row.id);
    if (result.created) minted += 1;
  }
  return { minted };
}
