import { withCronLock } from "@/lib/cron-lock";
import { swelloConfig } from "@/lib/swello/config";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { reconcileSwelloPlatformPostLinks } from "@/lib/swello/platform-post-link";

/** The 15-minute mount caps traffic at six GETs/tick (17,280 per 30 days).
 * Shutdown stops new pages and waits for the current short transaction. Scan
 * budget10s + final transaction4s + Redis release5s < shared drain20s.
 * A kill mid-transaction rolls back; a committed observation's CAS is durable.
 */
export function createSwelloStatusObserver() {
  let stopping = false;
  let active: Promise<unknown> | null = null;
  const enabled = () => !stopping && process.env.SWELLO_STATUS_SYNC_ENABLED === "true" && swelloConfig() !== null;
  return {
    run: async () => {
      if (!enabled() || active) return { ran: false };
      const task = withCronLock("swello-status-sync", 120_000, async () => {
        if (!enabled()) return { skipped: true };
        const deadline = Date.now() + 10_000;
        await reconcileSwelloPlatformPostLinks({ deadline, shouldContinue: enabled });
        const remaining = deadline - Date.now();
        if (!enabled() || remaining <= 0) return { skipped: true };
        return syncSwelloPostStatuses({ shouldContinue: enabled }, { maxOperations: 10, maxRequests: 6, maxDurationMs: remaining });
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
