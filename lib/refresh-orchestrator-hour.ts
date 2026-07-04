import type { SiteSettings } from "@prisma/client";

type InspirationHourFields = Pick<
  SiteSettings,
  "refreshOrchestratorHour" | "inspirationRefreshHour"
>;
type AutoRefreshHourFields = Pick<
  SiteSettings,
  "refreshOrchestratorHour" | "autoRefreshHour"
>;

/** Effective UTC hour for the inspiration-refresh cron. */
export function getEffectiveInspirationRefreshHour(
  settings: InspirationHourFields,
): number {
  return settings.refreshOrchestratorHour ?? settings.inspirationRefreshHour;
}

/** Effective UTC hour for the auto-refresh-views cron. */
export function getEffectiveAutoRefreshHour(
  settings: AutoRefreshHourFields,
): number {
  return settings.refreshOrchestratorHour ?? settings.autoRefreshHour;
}

/** Effective unified UTC hour for the refresh orchestrator cron. */
export function getEffectiveOrchestratorHour(
  settings: Pick<
    SiteSettings,
    "refreshOrchestratorHour" | "inspirationRefreshHour" | "autoRefreshHour"
  >,
): number {
  return (
    settings.refreshOrchestratorHour ??
    settings.inspirationRefreshHour ??
    settings.autoRefreshHour
  );
}

/** Display value for admin UI when orchestrator hour may be unset. */
export function getDisplayOrchestratorHour(
  settings: Pick<
    SiteSettings,
    "refreshOrchestratorHour" | "inspirationRefreshHour" | "autoRefreshHour"
  >,
): number {
  return (
    settings.refreshOrchestratorHour ??
    settings.inspirationRefreshHour ??
    settings.autoRefreshHour
  );
}
