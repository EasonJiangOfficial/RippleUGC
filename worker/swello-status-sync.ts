import { withCronLock } from "@/lib/cron-lock";
import { swelloSweepEnabled } from "@/lib/swello/config";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { reconcileSwelloPlatformPostLinks } from "@/lib/swello/platform-post-link";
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
  // ⛳ ONE ADMIN KILL SWITCH for both halves of this tick (owner 2026-09-11).
  // Status and metrics used to carry SEPARATE env flags, and that is exactly
  // what made "status off, metrics on" — a live Swello box that shadow mode
  // called idle — an expressible state. They are one answer now and can no
  // longer disagree, so the per-half budget SPLIT is unconditional: both halves
  // always run together, 3 provider requests each out of the 6/tick ceiling,
  // with the metrics half inheriting whatever the status half did not spend.
  //
  // ⚠️ THE WORKER IS A SEPARATE PROCESS WITH ITS OWN 30 s SETTINGS CACHE, and
  // the admin PATCH's `invalidateSettingsCache()` never reaches it. Accepted on
  // purpose HERE: this sweep publishes nothing and moves no money, so flipping
  // the switch off costs at worst 30 s more read-only GETs. The DISPATCH seam
  // does NOT accept that and reads fresh — see `swelloScheduleDispatchConfig`.
  const enabled = async () => !stopping && (await swelloSweepEnabled());
  return {
    run: async () => {
      if (!(await enabled()) || active) return { ran: false };
      const task = withCronLock("swello-status-sync", 120_000, async () => {
        if (!(await enabled())) return { skipped: true };
        const deadline = Date.now() + 10_000;
        await reconcileSwelloPlatformPostLinks({ deadline: Math.min(deadline, Date.now() + 2000), shouldContinue: enabled });
        const remaining = deadline - Date.now();
        if (!(await enabled()) || remaining <= 0) return { skipped: true };
        const status = await syncSwelloPostStatuses({ shouldContinue: enabled }, { maxOperations: 10, maxRequests: 3, maxDurationMs: Math.min(5000, remaining) });
        const metricsTime = deadline - Date.now();
        // A tick that cannot say how many requests it spent is charged the
        // full status share (3 of the 6/tick ceiling) rather than none, so the
        // metrics half can never be handed a budget the provider already saw.
        const used = status && Number.isInteger(status.requests) ? status.requests : 3;
        const requests = Math.max(0, 6 - used);
        if (!(await enabled()) || metricsTime <= 0 || requests === 0) return status;
        const metrics = await syncSwelloMetrics({ shouldContinue: enabled, importMetrics: importSwelloPostMetrics }, { maxOperations: 10, maxRequests: requests, maxDurationMs: metricsTime });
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
