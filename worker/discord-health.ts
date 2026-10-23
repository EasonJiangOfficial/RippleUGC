/**
 * Discord guild health sweep — the Railway-side clock for
 * `runDiscordHealthChecks`.
 *
 * Until this file existed the health runner had exactly one caller: an admin
 * click on GET /api/admin/discord-health. A dead invite, a missing category,
 * or a bot that left the guild stayed invisible until someone opened the
 * panel. This tick is what makes those findings reach the same alert system
 * every other housekeeping sweep uses.
 *
 * ORCHESTRATION ONLY. The checks live in lib/discord/health.ts (prisma-free,
 * next-free). The worker imports lib; lib never imports worker.
 */
import { runDiscordHealthChecks } from "@/lib/discord/health";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const ALERT_CODE = ALERT_CODES.DISCORD_HEALTH_CHECK_FAILED;

export interface DiscordHealthSweepSummary {
  passed: number;
  failed: number;
  unknown: number;
  rateLimited: boolean;
  stoppedReason: string | null;
}

function emptySummary(reason: string): DiscordHealthSweepSummary {
  return {
    passed: 0,
    failed: 0,
    unknown: 0,
    rateLimited: false,
    stoppedReason: reason,
  };
}

/**
 * One health tick. Never throws. Alert only on a DEFINITIVE `fail`.
 * `unknown` is "we could not tell" and must not page an operator.
 * Resolve only when every check passed. Unknown does nothing: a prior
 * fail alert stays open.
 */
export async function runDiscordHealthSweep(): Promise<DiscordHealthSweepSummary> {
  try {
    const report = await runDiscordHealthChecks();
    const failed = report.checks.filter((c) => c.state === "fail");
    const unknown = report.checks.filter((c) => c.state === "unknown");
    const passed = report.checks.filter((c) => c.state === "pass");
    const summary: DiscordHealthSweepSummary = {
      passed: passed.length,
      failed: failed.length,
      unknown: unknown.length,
      rateLimited: report.rateLimited,
      stoppedReason: null,
    };

    if (failed.length > 0) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_DISCORD_HEALTH,
        code: ALERT_CODE,
        message: `Discord health: ${failed.length} check(s) failed (${failed.map((c) => c.id).join(", ")})`,
        context: {
          failedIds: failed.map((c) => c.id),
          failedLabels: failed.map((c) => c.label),
          rateLimited: report.rateLimited,
        },
      });
    } else if (unknown.length === 0 && passed.length > 0) {
      await resolveAlert({
        source: ALERT_SOURCES.CRON_DISCORD_HEALTH,
        code: ALERT_CODE,
      });
    }
    return summary;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.CRON_DISCORD_HEALTH,
      code: ALERT_CODE,
      message: `Discord health sweep threw: ${message}`,
      error: err,
    });
    return emptySummary(`sweep threw: ${message}`);
  }
}
