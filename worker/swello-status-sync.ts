import { withCronLock } from "@/lib/cron-lock";
import { swelloConfig } from "@/lib/swello/config";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { reconcileSwelloPlatformPostLinks } from "@/lib/swello/platform-post-link";
import { fillSwelloYouTubeLinks } from "@/lib/swello/youtube-link-fallback";
import { syncSwelloMetrics } from "@/lib/swello/metrics-sync";
import { importSwelloPostMetrics } from "@/lib/swello/metrics-import";

/** The 15-minute mount caps traffic at six GETs/tick (17,280 per 30 days).
 * Shutdown stops new pages and waits for the current short transaction. Scan
 * budget10s + final transaction4s + Redis release5s < shared drain20s.
 * A kill mid-transaction rolls back; a committed observation's CAS is durable.
 */
export function createSwelloStatusObserver() {
  let stopping = false;
  let active: Promise<unknown> | null = null;
  const statusEnabled = () => !stopping && process.env.SWELLO_STATUS_SYNC_ENABLED === "true" && swelloConfig() !== null;
  const metricsEnabled = () => !stopping && process.env.SWELLO_METRICS_SYNC_ENABLED === "true" && swelloConfig() !== null;
  const enabled = () => statusEnabled() || metricsEnabled();
  return {
    run: async () => {
      if (!enabled() || active) return { ran: false };
      const task = withCronLock("swello-status-sync", 120_000, async () => {
        if (!enabled()) return { skipped: true };
        const deadline = Date.now() + 10_000;
        await reconcileSwelloPlatformPostLinks({ deadline: metricsEnabled() ? Math.min(deadline, Date.now() + 2000) : deadline, shouldContinue: enabled });
        const remaining = deadline - Date.now();
        if (!enabled() || remaining <= 0) return { skipped: true };
        const split = metricsEnabled();
        const status = statusEnabled() ? await syncSwelloPostStatuses({ shouldContinue: statusEnabled }, { maxOperations: 10, maxRequests: split ? 3 : 6, maxDurationMs: split ? Math.min(5000, remaining) : remaining }) : null;
        // After status sync, so a URL Swello sends this tick always wins.
        if (status && deadline > Date.now()) await fillSwelloYouTubeLinks({ deadline: split ? Math.min(deadline, Date.now() + 3000) : deadline, shouldContinue: statusEnabled });
        const metricsTime = deadline - Date.now();
        const used = status ? (Number.isInteger(status.requests) ? status.requests : (split ? 3 : 6)) : 0;
        const requests = Math.max(0, 6 - used);
        if (!metricsEnabled() || metricsTime <= 0 || requests === 0) return status ?? { skipped: true };
        const metrics = await syncSwelloMetrics({ shouldContinue: metricsEnabled, importMetrics: importSwelloPostMetrics }, { maxOperations: 10, maxRequests: requests, maxDurationMs: metricsTime });
        return { status, metrics };
      });
      active = task;
      try { return await task; }
      finally { active = null; }
    },
    shutdown: async () => {
      stopping = true;
      try { await active; } catch { /* run's caller reports the failed tick */ }
    },
  };
}
