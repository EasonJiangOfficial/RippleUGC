import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";

const { releaseHeld, markShuttingDown } = vi.hoisted(() => ({
  releaseHeld: vi.fn(async () => 1),
  markShuttingDown: vi.fn(),
}));
vi.mock("@/lib/cron-lock", () => ({
  releaseHeldCronLocks: releaseHeld,
  markCronLockShuttingDown: markShuttingDown,
}));
import { installCronLockShutdown } from "../cron-lock-shutdown";
import { installRetryShutdown } from "../retry-shutdown";

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
const makeHost = () => Object.assign(new EventEmitter(), { pid: 123, kill: vi.fn() });

it("releases held locks once on SIGTERM and re-raises after completion", async () => {
  let finish!: (count: number) => void;
  const release = vi.fn(() => new Promise<number>(resolve => { finish = resolve; }));
  const host = makeHost();
  installCronLockShutdown(release, host);
  host.emit("SIGTERM"); host.emit("SIGINT");
  expect(release).toHaveBeenCalledTimes(1);
  // New acquisitions stop BEFORE the release runs.
  expect(markShuttingDown).toHaveBeenCalledTimes(1);
  expect(markShuttingDown.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0]);
  expect(host.kill).not.toHaveBeenCalled();
  finish(2); await Promise.resolve();
  expect(host.kill).toHaveBeenCalledExactlyOnceWith(123, "SIGTERM");
  expect(host.listenerCount("SIGTERM")).toBe(0);
  expect(host.listenerCount("SIGINT")).toBe(0);
});

it("uses the held-lock release by default", async () => {
  const host = makeHost();
  installCronLockShutdown(undefined, host);
  host.emit("SIGTERM"); await Promise.resolve();
  expect(releaseHeld).toHaveBeenCalledTimes(1);
  expect(host.kill).toHaveBeenCalledExactlyOnceWith(123, "SIGTERM");
});

it("does not re-raise while another signal listener remains", async () => {
  const host = makeHost();
  installCronLockShutdown(async () => 1, host);
  const other = vi.fn(); host.on("SIGTERM", other);
  host.emit("SIGTERM"); await Promise.resolve();
  expect(other).toHaveBeenCalledTimes(1);
  expect(host.kill).not.toHaveBeenCalled();
  expect(host.listenerCount("SIGTERM")).toBe(1);
});

it.each(["locks", "retries"])("re-raises exactly once when %s finishes last", async last => {
  let finishLocks!: (count: number) => void;
  let finishRetries!: () => void;
  const release = vi.fn(() => new Promise<number>(resolve => { finishLocks = resolve; }));
  const close = vi.fn(() => new Promise<void>(resolve => { finishRetries = resolve; }));
  const host = makeHost();
  installCronLockShutdown(release, host);
  installRetryShutdown({ close }, host);
  host.emit("SIGTERM");
  if (last === "locks") finishRetries(); else finishLocks(1);
  await Promise.resolve();
  expect(host.kill).not.toHaveBeenCalled();
  if (last === "locks") finishLocks(1); else finishRetries();
  await Promise.resolve();
  expect(release).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(host.kill).toHaveBeenCalledExactlyOnceWith(123, "SIGTERM");
});

it("cuts a hanging release at five seconds and ignores late completion", async () => {
  vi.useFakeTimers();
  let finish!: (count: number) => void;
  const host = makeHost();
  installCronLockShutdown(() => new Promise<number>(resolve => { finish = resolve; }), host);
  host.emit("SIGINT");
  await vi.advanceTimersByTimeAsync(4999);
  expect(host.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(host.kill).toHaveBeenCalledExactlyOnceWith(123, "SIGINT");
  finish(1); await Promise.resolve();
  expect(host.kill).toHaveBeenCalledTimes(1);
});

it.each(["reject", "throw"])("still exits when release %s", async mode => {
  const host = makeHost();
  installCronLockShutdown(() => {
    if (mode === "throw") throw new Error("failed");
    return Promise.reject(new Error("failed"));
  }, host);
  host.emit("SIGTERM"); await Promise.resolve();
  expect(host.kill).toHaveBeenCalledExactlyOnceWith(123, "SIGTERM");
});

it("worker/index.ts installs the handler exactly once, as a top-level statement outside every role gate", () => {
  const file = path.resolve(__dirname, "..", "index.ts");
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const topLevel = source.statements.filter(node =>
    ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) &&
    node.expression.expression.getText(source) === "installCronLockShutdown" &&
    node.expression.arguments.length === 0);
  expect(topLevel).toHaveLength(1);
  // Any call anywhere (including inside a role gate) counts; only one may exist.
  expect(text.match(/\binstallCronLockShutdown\s*\(/g)).toHaveLength(1);
});
