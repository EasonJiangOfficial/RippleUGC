import type { EventEmitter } from "node:events";
import { markCronLockShuttingDown, releaseHeldCronLocks } from "@/lib/cron-lock";

type Host = Pick<EventEmitter, "on" | "removeListener" | "listenerCount"> & {
  pid: number;
  kill(pid: number, signal: NodeJS.Signals): unknown;
};

export function installCronLockShutdown(release = releaseHeldCronLocks, host: Host = process) {
  let draining = false;
  const terminate = () => drain("SIGTERM");
  const interrupt = () => drain("SIGINT");
  function drain(signal: NodeJS.Signals) {
    if (draining) return;
    draining = true;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      host.removeListener("SIGTERM", terminate);
      host.removeListener("SIGINT", interrupt);
      // Other listeners already received this signal. Never invoke them twice
      // or replace their shutdown policy; restore Node's default only when alone.
      if (host.listenerCount(signal) === 0) host.kill(host.pid, signal);
    };
    // Best effort only: a hung release must not trap process shutdown.
    const timer = setTimeout(finish, 5_000);
    // Stop new acquisitions first, so nothing is locked after the release.
    markCronLockShuttingDown();
    try { void release().then(finish, finish); } catch { finish(); }
  }
  host.on("SIGTERM", terminate);
  host.on("SIGINT", interrupt);
}
