import type { EventEmitter } from "node:events";

type Host = Pick<EventEmitter, "on" | "removeListener" | "listenerCount"> & {
  pid: number;
  kill(pid: number, signal: NodeJS.Signals): unknown;
};

export function installRetryShutdown(worker: { close(): Promise<void> }, host: Host = process) {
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
    // Best effort only: deployment grace must exceed this bound. A hard kill
    // still surfaces as a failed stalled job, never an automatic metrics replay.
    const timer = setTimeout(finish, 20_000);
    try { void worker.close().then(finish, finish); } catch { finish(); }
  }
  host.on("SIGTERM", terminate);
  host.on("SIGINT", interrupt);
}
