/**
 * Refresh every creator of a community, one creator at a time per lane.
 *
 * Owner, 2026-11-12: "also add a refresh all creators on my creators page for
 * community". Each creator goes through the SAME per-creator refresh the coach's
 * creator page runs (POST /api/org/members/[id]/refresh): every account, then
 * the cross-platform matching, inside that creator's own request. A single
 * community-wide request (POST /api/community/refresh) syncs every account of
 * every member in ONE function run, and UGM's 163 accounts can outrun its 300 s
 * limit, which would also skip the matching. This way no request carries more
 * than one creator, and one creator's failure never stops the rest.
 */
import type { CoachRefreshResult } from "@/components/org/coach-api";

export interface RefreshAllSummary {
  /** Creators refreshed. */
  done: number;
  /** Creators the server refused for now: refreshed minutes ago, or no refreshes left today. */
  limited: number;
  /** Creators whose refresh failed. */
  failed: number;
  /** Videos written or updated, over every refreshed creator. */
  synced: number;
  /** Creators whose matching was still running when their refresh answered: the jobs to poll. */
  matching: { creatorId: string; jobId: string }[];
}

/** How many creators refresh at the same time. */
export const REFRESH_ALL_LANES = 3;

export async function refreshAllCreators(
  creatorIds: readonly string[],
  refresh: (creatorId: string) => Promise<CoachRefreshResult>,
  onProgress?: (finished: number, total: number) => void,
  lanes: number = REFRESH_ALL_LANES,
): Promise<RefreshAllSummary> {
  const summary: RefreshAllSummary = { done: 0, limited: 0, failed: 0, synced: 0, matching: [] };
  let next = 0;
  let finished = 0;
  const lane = async () => {
    while (next < creatorIds.length) {
      const id = creatorIds[next++];
      const r = await refresh(id).catch((): CoachRefreshResult => ({ kind: "error" }));
      if (r.kind === "ok") {
        summary.done++;
        summary.synced += r.body.synced;
        if (r.body.matched === false && r.body.matchJobId) {
          summary.matching.push({ creatorId: id, jobId: r.body.matchJobId });
        }
      } else if (r.kind === "limited") summary.limited++;
      else summary.failed++;
      onProgress?.(++finished, creatorIds.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(lanes, creatorIds.length)) }, lane));
  return summary;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The toast after a run: what happened, in one or two short sentences. */
export function refreshAllMessage(s: Omit<RefreshAllSummary, "matching">): { tone: "success" | "warning" | "error"; text: string } {
  const parts: string[] = [];
  // "Students": the owner's word for a community's creators (2026-11-16).
  if (s.done > 0) parts.push(`Refreshed ${plural(s.done, "student", "students")}.`);
  if (s.limited > 0) parts.push(`${plural(s.limited, "student was", "students were")} refreshed recently. Try them again later.`);
  if (s.failed > 0) parts.push(`${plural(s.failed, "student", "students")} could not be refreshed.`);
  if (parts.length === 0) return { tone: "success", text: "No students to refresh." };
  const tone = s.failed > 0 ? (s.done > 0 ? "warning" : "error") : s.limited > 0 ? "warning" : "success";
  return { tone, text: parts.join(" ") };
}
