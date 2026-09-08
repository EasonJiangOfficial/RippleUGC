import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { installRetryShutdown } from "../retry-shutdown";

afterEach(() => vi.useRealTimers());
function setup(close: () => Promise<void>) {
  const host = Object.assign(new EventEmitter(), { pid: 123, kill: vi.fn() });
  installRetryShutdown({ close }, host);
  return host;
}
it("drains once and restores the original signal only after completion", async () => {
  let finish!: () => void;
  const close = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const host = setup(close);
  host.emit("SIGTERM"); host.emit("SIGINT");
  expect(close).toHaveBeenCalledTimes(1);
  expect(host.kill).not.toHaveBeenCalled();
  finish(); await Promise.resolve(); await Promise.resolve();
  expect(host.kill).toHaveBeenCalledWith(123, "SIGTERM");
  expect(host.listenerCount("SIGTERM")).toBe(0);
});
it.each(["reject", "hang"])("does not trap shutdown when close %s", async mode => {
  vi.useFakeTimers();
  const host = setup(() => mode === "reject" ? Promise.reject(new Error("closed")) : new Promise(() => {}));
  host.emit("SIGINT");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(host.kill).toHaveBeenCalledExactlyOnceWith(123, "SIGINT");
});
it("does not re-deliver signals to another shutdown owner", async () => {
  const host = setup(() => Promise.resolve());
  const other = vi.fn(); host.on("SIGTERM", other);
  host.emit("SIGTERM"); await Promise.resolve();
  expect(other).toHaveBeenCalledTimes(1);
  expect(host.kill).not.toHaveBeenCalled();
  expect(host.listenerCount("SIGTERM")).toBe(1);
});
