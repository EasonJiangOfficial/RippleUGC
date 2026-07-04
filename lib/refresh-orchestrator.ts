/**
 * Unified refresh orchestrator scheduling decision (Phase 2).
 *
 * Pure, side-effect-free — unit-tested in isolation. The hourly worker tick
 * reads SiteSettings + the `refresh-orchestrator` heartbeat, calls
 * `decideRefreshOrchestrator`, then runs the enabled job bodies when due.
 */
import {
  shouldRunAutoRefresh,
  type AutoRefreshSkipReason,
} from "@/lib/auto-refresh-schedule";

export type RefreshOrchestratorSkipReason =
  | "both-disabled"
  | AutoRefreshSkipReason;

export type RefreshOrchestratorRunReason = "due" | "catchup";

export interface RefreshOrchestratorJobs {
  autoRefresh: boolean;
  inspirationRefresh: boolean;
}

export type RefreshOrchestratorDecision =
  | { run: false; reason: RefreshOrchestratorSkipReason }
  | {
      run: true;
      reason: RefreshOrchestratorRunReason;
      jobs: RefreshOrchestratorJobs;
    };

export interface RefreshOrchestratorScheduleInput {
  autoRefreshEnabled: boolean;
  inspirationAutoRefresh: boolean;
  /** Unified UTC hour (0–23) from refreshOrchestratorHour or legacy fallbacks. */
  orchestratorHour: number;
  now: Date;
  /** `lastRunAt` from the `refresh-orchestrator` heartbeat, or null. */
  lastRunAt: Date | null;
}

/**
 * Decide whether this hourly tick should run the unified refresh orchestrator
 * and which job bodies to execute when it runs.
 */
export function decideRefreshOrchestrator(
  input: RefreshOrchestratorScheduleInput,
): RefreshOrchestratorDecision {
  const {
    autoRefreshEnabled,
    inspirationAutoRefresh,
    orchestratorHour,
    now,
    lastRunAt,
  } = input;

  if (!autoRefreshEnabled && !inspirationAutoRefresh) {
    return { run: false, reason: "both-disabled" };
  }

  const schedule = shouldRunAutoRefresh({
    enabled: true,
    targetHour: orchestratorHour,
    now,
    lastRunAt,
  });

  if (!schedule.run) {
    return { run: false, reason: schedule.reason };
  }

  return {
    run: true,
    reason: schedule.reason,
    jobs: {
      autoRefresh: autoRefreshEnabled,
      inspirationRefresh: inspirationAutoRefresh,
    },
  };
}
