import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
import { formatDurationMs } from "@/components/workspace/dashboard/format";

/**
 * Per-post editing-timing fields (Ultra Inc 8, requirement F/H).
 *
 * These are populated by the backend planner projection alongside the money-free
 * `ViewerPlannerPost`. They are declared here as an ADDITIVE, all-optional
 * extension so the frontend can consume them WITHOUT editing the backend-owned
 * `lib/planner/viewer-post.ts` contract (parallel-increment coordination): a
 * plain `ViewerPlannerPost` trivially satisfies an all-optional extension, so
 * `readTiming` is a safe widening cast (never `any`).
 *
 * Money-free by construction — net editing time + closed-break count only, never
 * payout/earnings.
 */
export interface ViewerPostTiming {
  /** Accumulated net editing time across every revision round, in ms. */
  readonly editNetMs?: number | null;
  /** Accumulated closed-break count across every revision round. */
  readonly editBreakCount?: number | null;
  /** The currently OPEN break, if the post is paused. Presence = paused. */
  readonly openBreak?: { readonly id: string; readonly startedAt: string } | null;
}

export type ViewerPlannerPostTimed = ViewerPlannerPost & ViewerPostTiming;

/** Read the additive timing fields off a money-free viewer post. */
export function readTiming(post: ViewerPlannerPost): ViewerPostTiming {
  return post as ViewerPlannerPostTimed;
}

/**
 * "took 42m · 2 breaks" style label for a finished/accumulated edit, or `null`
 * when there is no net time to show (never-edited / still zero).
 */
export function formatEditTimeLabel(
  t: Pick<ViewerPostTiming, "editNetMs" | "editBreakCount">,
): string | null {
  if (t.editNetMs == null || t.editNetMs <= 0) return null;
  const dur = formatDurationMs(t.editNetMs);
  const breaks = t.editBreakCount ?? 0;
  if (breaks <= 0) return `took ${dur}`;
  return `took ${dur} · ${breaks} ${breaks === 1 ? "break" : "breaks"}`;
}
