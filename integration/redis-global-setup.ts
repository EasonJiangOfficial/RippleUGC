import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { resolveTestRedisUrl } from "./redis";

/**
 * vitest globalSetup for the real-BullMQ project (runs ONCE before any
 * `*.redis.test.ts` file). Provides a disposable Redis, mirroring what
 * `docker-compose.test.yml` + `integration/global-setup.ts` do for Postgres.
 *
 * Two modes, in priority order:
 *
 *   1. `REDIS_TEST_URL` is set  — assume the caller already provided a Redis
 *      (the GitHub Actions `redis:7` service container, or a developer's own
 *      docker run). We only wait for it to answer PING; we never spawn and
 *      never shut it down.
 *   2. otherwise — spawn a local `redis-server` on port 63799 with persistence
 *      fully disabled (`--save '' --appendonly no`), so the instance is pure RAM
 *      and dies with the test run. This is the macOS/no-docker path: this repo's
 *      Postgres harness needs docker, but Redis does not — a single static
 *      binary is enough, which keeps the BullMQ suite runnable on a laptop that
 *      has no container runtime at all.
 *
 * Deliberately NOT folded into `vitest.integration.config.ts`: that project's
 * globalSetup runs `prisma migrate deploy` and hard-requires Postgres, so the
 * BullMQ tests would inherit a database dependency they do not have. Keeping
 * them in their own project means real-BullMQ coverage runs anywhere a
 * `redis-server` binary exists.
 */

const REDIS_STARTUP_TIMEOUT_MS = 15_000;

let child: ChildProcess | null = null;

/** Resolve once the TCP port accepts a connection, or reject after `timeoutMs`. */
async function waitForPort(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.connect({ host, port });
      const done = (result: boolean) => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(result);
      };
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
      socket.setTimeout(1_000, () => done(false));
    });
    if (ok) return;
    if (Date.now() > deadline) {
      throw new Error(
        `[integration/redis] Redis at ${host}:${port} did not become reachable ` +
          `within ${timeoutMs}ms.`,
      );
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

/** True when something is already listening (a leftover server, or CI's container). */
async function isReachable(host: string, port: number): Promise<boolean> {
  try {
    await waitForPort(host, port, 500);
    return true;
  } catch {
    return false;
  }
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  // Throws if the URL is not unmistakably a disposable local/CI Redis. Runs
  // BEFORE we spawn or connect to anything.
  const url = resolveTestRedisUrl();
  const parsed = new URL(url);
  const host = parsed.hostname;
  const port = Number(parsed.port) || 6379;

  const externallyProvided = Boolean(process.env.REDIS_TEST_URL?.trim());

  if (externallyProvided) {
    await waitForPort(host, port, REDIS_STARTUP_TIMEOUT_MS);
    return async () => {
      /* not ours to stop */
    };
  }

  // A leftover server from an interrupted run is fine to reuse — it is on our
  // dedicated port, is persistence-free, and every test namespaces its keys.
  if (await isReachable(host, port)) {
    return async () => {
      /* not ours to stop */
    };
  }

  child = spawn(
    "redis-server",
    [
      "--port",
      String(port),
      "--bind",
      "127.0.0.1",
      // Pure RAM: no RDB snapshots, no AOF, nothing written to disk.
      "--save",
      "",
      "--appendonly",
      "no",
      // Never let a runaway test suite eat the machine.
      "--maxmemory",
      "256mb",
      "--maxmemory-policy",
      "noeviction",
    ],
    { stdio: "ignore" },
  );

  child.on("error", (err) => {
    throw new Error(
      `[integration/redis] failed to spawn \`redis-server\` (${err.message}). ` +
        "Install one (macOS: `brew install redis`; Debian: `apt-get install redis-server`) " +
        "or point REDIS_TEST_URL at a disposable Redis you already run.",
    );
  });

  try {
    await waitForPort(host, port, REDIS_STARTUP_TIMEOUT_MS);
  } catch (err) {
    child?.kill("SIGKILL");
    child = null;
    throw err;
  }

  return async () => {
    if (!child) return;
    const proc = child;
    child = null;
    await new Promise<void>((resolve) => {
      proc.once("exit", () => resolve());
      proc.kill("SIGTERM");
      // Belt and braces — a wedged server must not hang the suite.
      setTimeout(() => {
        proc.kill("SIGKILL");
        resolve();
      }, 3_000).unref?.();
    });
  };
}
